import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { openSync } from 'node:fs';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveAppPaths, type AppPaths } from '../../src/config/app-paths.js';
import { appCli, installedVersion } from '../../src/upgrade/app-install.js';
import { startFakeModel, type FakeModel } from '../fixtures/fake-model.js';
import { useOpenCodeHome } from '../fixtures/opencode-home.js';
import { runtimeHome, type FeishuEntry } from '../fixtures/runtime-home.js';

const run = promisify(execFile);
/** Processes are found by this name, so it must not be one that a real bot of this computer has. */
const profile = `e2e-${String(process.pid)}`;

/** Bot, supervisor, guardian, update worker and npm as real processes of `dist/`; only Feishu and the registry are stand-ins. */
describe.runIf(process.env.LARK_BOT_E2E === '1' && process.platform === 'linux')('the bot as a resident service', () => {
  let root: string;
  let paths: AppPaths;
  let computer: Awaited<ReturnType<typeof runtimeHome>>;
  let model: FakeModel;
  let guardian: ChildProcess | undefined;
  let env: NodeJS.ProcessEnv;

  const cli = (...args: string[]) => run(process.execPath, [appCli(paths), ...args], { env }).catch((error: Error & { stdout?: string }) => {
    throw new Error(`${error.message}\n${error.stdout ?? ''}`);
  });
  const json = async <T>(...file: string[]): Promise<T> => JSON.parse(await readFile(join(...file), 'utf8')) as T;
  const until = <T>(check: () => Promise<T>, timeout = 30_000): Promise<T> => vi.waitFor(check, { timeout, interval: 100 });
  /** Processes that hold the Feishu connection right now. */
  const connected = async (): Promise<string[]> => {
    const open = new Map<number, string>();
    for (const { pid, source, event } of await computer.feishu()) {
      if (event === 'connect') open.set(pid, source);
      if (event === 'disconnect') open.delete(pid);
    }
    return [...open].filter(([pid]) => alive(pid)).map(([, source]) => source);
  };
  const enginePid = async (): Promise<number> => (await json<{ pid: number }>(paths.profilePath(profile, 'guardian', 'heartbeat.json'))).pid;
  const appears = (text: string, since: number, timeout?: number): Promise<FeishuEntry> => until(async () => {
    const entries = (await computer.feishu()).slice(since);
    const found = entries.find(({ content }) => JSON.stringify(content ?? '').includes(text));
    if (!found) throw new Error(`"${text}" is not in the chat:\n${JSON.stringify(entries).slice(-2_000)}`);
    return found;
  }, timeout).catch(async (error: Error) => {
    const log = await readFile(join(root, 'guardian.log'), 'utf8').catch(() => '');
    throw new Error(`${error.message}\n${log.slice(-6_000)}`);
  });
  const guardianMode = async (): Promise<string> => (await json<{ mode: string }>(paths.root, 'guardian.json')).mode;
  /** Ask for the update in the chat and confirm it on the card. */
  const update = async (): Promise<number> => {
    const since = (await computer.feishu()).length;
    await computer.say('/upgrade');
    const { content } = await appears('"decision":"confirm"', since);
    let confirm: unknown;
    JSON.parse(JSON.stringify(content), (_key, node: unknown) => {
      if (node && typeof node === 'object' && (node as { decision?: unknown }).decision === 'confirm') confirm = node;
      return node;
    });
    await computer.press(confirm);
    return since;
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'lark-bot-runtime-'));
    computer = await runtimeHome(root);
    model = await startFakeModel();
    await useOpenCodeHome(root, model.url);
    paths = resolveAppPaths(join(root, 'bot'));
    env = {
      ...process.env,
      PATH: computer.path,
      LARK_BOT_HOME: paths.root,
      LARK_BOT_UPGRADE_REGISTRY: computer.registry.url,
      LARK_BOT_HEARTBEAT_MS: '200',
      LARK_BOT_GUARDIAN_POLL_MS: '200',
      LARK_BOT_GUARDIAN_STALE_MS: '1500',
      LARK_BOT_GUARDIAN_ENGINE_DEAD_MS: '3000',
    };
    await computer.registry.publish('0.4.1');
    await run(process.execPath, [
      join(import.meta.dirname, '..', '..', 'dist', 'cli.js'), 'setup',
      '--profile', profile, '--app-id', 'cli_test', '--app-secret', 'secret', '--tenant', 'feishu', '--agent', 'opencode',
    ], { env: { ...env, LARK_BOT_SETUP_PACKAGE: 'hailit@0.4.1' } });
  }, 120_000);

  afterAll(async () => {
    guardian?.kill();
    await cli('service', 'uninstall', '--profile', profile).catch(() => undefined);
    computer.registry.close();
    await model.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }, 60_000);

  it('runs in the background without systemd and comes back when its process is killed', async () => {
    expect((await cli('service', 'status', '--profile', profile)).stdout).toContain('linux-portable');
    const first = await until(enginePid);
    expect(await connected()).toEqual(['hailit']);
    process.kill(first, 'SIGKILL');
    await until(async () => expect(await enginePid()).not.toBe(first));
    await until(async () => expect(await connected()).toEqual(['hailit']));
  }, 60_000);

  it('hands Feishu to the guardian while the bot hangs, and takes it back afterwards', async () => {
    const guardianLog = openSync(join(root, 'guardian.log'), 'a');
    guardian = spawn(process.execPath, [appCli(paths), 'guardian', 'run', '--profile', profile], { env, stdio: ['ignore', guardianLog, guardianLog] });
    const pid = await enginePid();
    await until(async () => expect((await json<{ profileSeenUp: boolean }>(paths.root, 'guardian.json')).profileSeenUp).toBe(true));
    process.kill(pid, 'SIGSTOP');
    await until(async () => expect(await guardianMode()).toBe('takeover'));
    const since = (await computer.feishu()).length;
    await computer.say('/safemode status');
    expect(await appears('守护已接管', since)).toMatchObject({ source: 'hailit-guardian' });
    process.kill(pid, 'SIGCONT');
    await until(async () => expect(await guardianMode()).toBe('standby'));
    expect(await connected()).toEqual(['hailit']);
    expect(await enginePid()).toBe(pid);
  }, 60_000);

  it('updates from the chat and says so once the new version runs', async () => {
    await computer.registry.publish('0.5.0');
    const since = await update();
    await appears('已更新到 `0.5.0`', since, 90_000);
    expect(installedVersion(paths)).toBe('0.5.0');
    expect(await connected()).toEqual(['hailit']);
    await until(async () => expect(await json(paths.root, 'upgrade-state.json')).toMatchObject({
      lastUpgrade: { fromVersion: '0.4.1', toVersion: '0.5.0' },
    }));
  }, 120_000);

  it('keeps the running version when the new one does not start', async () => {
    const pid = await enginePid();
    await computer.registry.publish('0.6.0', 'throw new Error("broken build");');
    await appears('没能更新到 `0.6.0`', await update(), 90_000);
    expect(installedVersion(paths)).toBe('0.5.0');
    expect(await enginePid()).toBe(pid);
    await expect(access(`${paths.appDir}.previous`)).rejects.toThrow();
  }, 120_000);

  it('rescues a version that breaks later: guardian, safe mode with the real agent, rollback', async () => {
    await computer.registry.publish('0.7.0', 'if (process.argv[2] === "start") throw new Error("broken at start");');
    await update();
    await until(async () => expect(await guardianMode()).toBe('takeover'), 120_000);
    expect(installedVersion(paths)).toBe('0.7.0');

    let since = (await computer.feishu()).length;
    await computer.say('/safemode');
    await appears('安全模式已就绪', since, 60_000);
    since = (await computer.feishu()).length;
    await computer.say('why does the bot not start?');
    expect(await appears('tok0 tok1 tok2', since, 60_000)).toMatchObject({ source: 'hailit-guardian' });

    await cli('upgrade', '--profile', profile, '--rollback', '--yes', '--restart');
    expect(installedVersion(paths)).toBe('0.5.0');
    await until(async () => expect(await guardianMode()).toBe('standby'));
    await until(async () => expect(await connected()).toEqual(['hailit']));
  }, 300_000);

  it('stays down when it was stopped on purpose', async () => {
    await cli('service', 'stop', '--profile', profile);
    await until(async () => expect(await guardianMode()).toBe('takeover'));
    const since = (await computer.feishu()).length;
    await computer.say('/safemode exit');
    await appears('当前不在安全模式', since);
    expect(await connected()).toEqual(['hailit-guardian']);
    await cli('service', 'start', '--profile', profile);
    await until(async () => expect(await connected()).toEqual(['hailit']));
  }, 60_000);
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
