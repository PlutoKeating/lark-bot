import { execFile } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { DshAdapter } from '../../src/adapters/dsh/adapter.js';
import { dsh } from '../../src/adapters/dsh/index.js';
import { ensureSafeProfile, probeSafeProfile, safeProfileName } from '../../src/adapters/dsh/safe-profile.js';
import { SdkDshAdapter } from '../../src/adapters/dsh/sdk-adapter.js';
import { DEFAULT_SAFE_SDK_PROFILE, ensureSdkProfile, resolveSdkLaunch } from '../../src/adapters/dsh/sdk-runtime.js';
import type { AgentAdapter, AgentRunOptions } from '../../src/adapters/types.js';
import { installPlugin, useDshHome } from '../fixtures/dsh-home.js';
import { startFakeModel, type FakeModel } from '../fixtures/fake-model.js';
import { collect, textOf } from '../fixtures/runs.js';

/** Drives the installed `dsh` in a home of its own, with a model that needs no network. */
describe.runIf(process.env.LARK_BOT_E2E === '1')('DeepSeek Harness adapter', () => {
  let root: string;
  let model: FakeModel;
  let adapter: AgentAdapter;
  /** Stands between dsh and the internet and lets nothing through. */
  let gate: Server;
  const command = process.env.LARK_BOT_DSH_COMMAND ?? 'dsh';

  const create = (definition = dsh): AgentAdapter => definition.create({ command, stateDir: join(root, 'state') });
  const options = (prompt: string, extra: Partial<AgentRunOptions> = {}): AgentRunOptions => ({
    runId: prompt, runtimeKey: 'scope', prompt, cwd: join(root, 'a'), sessionId: undefined,
    provider: 'fake', model: 'fake', images: undefined, stopGraceMs: undefined, ...extra,
  });
  const dshFile = (...path: string[]): string => join(root, 'home', '.dsh', ...path);

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'lark-bot-dsh-'));
    model = await startFakeModel({ shellTool: 'bash' });
    gate = createServer();
    gate.on('connect', (_request, socket) => { socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); });
    await new Promise<void>((resolve) => { gate.listen(0, '127.0.0.1', resolve); });
    const proxy = `http://127.0.0.1:${String((gate.address() as AddressInfo).port)}`;
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) vi.stubEnv(name, proxy);
    for (const name of ['NO_PROXY', 'no_proxy']) vi.stubEnv(name, '127.0.0.1,localhost');
    await Promise.all([mkdir(join(root, 'a')), useDshHome(root, model.url)]);
    adapter = create();
  }, 60_000);

  afterAll(async () => {
    await adapter.dispose();
    await model.close();
    gate.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it('uses the models the user set up in a profile, and the same default', async () => {
    const provider = (await adapter.providers!.listProviders()).find(({ id }) => id === 'fake');
    expect(provider).toMatchObject({ displayName: 'Fake', models: [{ id: 'fake' }, { id: 'other' }, { id: 'brand-new' }] });
    expect(await adapter.providers!.defaultModelSelection()).toEqual({ provider: 'fake', model: 'fake' });
  }, 30_000);

  it('goes from an address and a key to an answer, for all of dsh, and back', async () => {
    const providers = adapter.providers!;
    await providers.setCredential('MINE_API_KEY', 'good-key');
    const connected = await providers.connectProvider({ id: 'mine', baseURL: model.url }, 'MINE_API_KEY');
    expect(connected.problem).toBeUndefined();
    expect(connected.models.map(({ id }) => id)).toEqual(['fake', 'other', 'brand-new']);
    const route = await providers.useModel('mine/other', true);
    expect(route).toEqual({ provider: 'mine', model: 'other' });
    expect(textOf(await collect(adapter.run(options('hello', route))))).toBe('tok0 tok1 tok2 ');
    expect(model.keys.at(-1)).toBe('Bearer good-key');
    expect(readFileSync(dshFile('cordis.patch.yml'), 'utf8')).not.toContain('good-key');
    const { stdout } = await promisify(execFile)(command, ['--profile', 'web', '--dump-config']);
    expect(stdout).toContain('MINE_API_KEY');

    expect(await providers.removeProvider('mine')).toBe(true);
    expect((await providers.listProviders()).map(({ id }) => id)).not.toContain('mine');
  }, 60_000);

  it('picks up a provider and a plugin the user adds to a profile while dsh runs', async () => {
    // What the bot wrote for all of dsh would win over a profile.
    await rm(dshFile('cordis.patch.yml'));
    const profile = dshFile('profiles', 'mine');
    await installPlugin(profile, 'user-plugin', {
      'index.js': `
        export const name = 'user-plugin';
        export const inject = ['systemPrompt'];
        export function apply(ctx, { text }) {
          ctx.systemPrompt.section({ name: 'user-plugin', order: 1, text: 'PLUGIN ' + text });
        }
      `,
    }, [{ insert: [{ id: 'user-plugin', name: 'user-plugin', config: { text: 'as shipped' } }] }]);
    await writeFile(join(profile, 'cordis.patch.yml'), stringify([
      { id: 'user-plugin', config: { text: 'as configured' } },
      { id: 'llm-pi-ai', config: { providers: { second: {
        displayName: 'Second', api: 'openai-completions', baseURL: model.url, headers: { authorization: 'Bearer second' },
        models: [{ id: 'm', name: 'M', contextWindow: 200_000, maxTokens: 1_000 }],
      } } } },
    ]));
    const events = await collect(adapter.run(options('hello', { provider: 'second', model: 'm' })));
    expect(textOf(events)).toBe('tok0 tok1 tok2 ');
    expect(model.keys.at(-1)).toBe('Bearer second');
    expect(model.systems.at(-1)).toContain('PLUGIN as configured');
    await rm(profile, { recursive: true });
  }, 40_000);

  it('goes on with a goal by itself until it is stopped and paused', async () => {
    const followUps = vi.fn();
    adapter.onFollowUp(followUps);
    const sessionId = adapter.newSessionId();
    expect(await adapter.nativeCommand!({ ...options(''), sessionId }, '/goal SLOW', true)).toMatchObject({ kind: 'success' });
    await vi.waitFor(() => expect(followUps).toHaveBeenCalled(), { timeout: 5_000 });
    const { run, runtimeKey } = followUps.mock.calls[0]![0];
    expect(runtimeKey).toBe('scope');
    const ended = collect(run);
    expect(await adapter.pauseGoals!((id) => id === sessionId)).toBe(1);
    await run.stop();
    expect((await ended).at(-1)).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
    await new Promise((resolve) => { setTimeout(resolve, 1_000); });
    expect(followUps).toHaveBeenCalledTimes(1);
    expect(await adapter.pauseGoals!((id) => id === sessionId)).toBe(0);
  }, 30_000);

  it('answers on the core of dsh alone, over the SDK and one process at a time', async () => {
    const home = join(root, 'home');
    const safe = { home, command, args: ['--profile', DEFAULT_SAFE_SDK_PROFILE], profile: DEFAULT_SAFE_SDK_PROFILE, bridgeTools: false };
    expect(await ensureSdkProfile(safe)).toMatchObject({ ok: true });
    const official = new SdkDshAdapter({ launch: () => resolveSdkLaunch(safe), providers: () => adapter.providers, bridgeServer: false });
    expect(textOf(await collect(official.run(options('hello'))))).toContain('tok0 tok1 tok2');
    await official.dispose();

    // This profile has no models of its own, so it takes those of all of dsh.
    await adapter.providers!.upsertProvider({ id: 'fake', displayName: 'Fake again' });
    await adapter.providers!.setDefaultModel('fake/fake');
    await ensureSafeProfile({ home, dshProfile: 'lark-bot' });
    expect(await probeSafeProfile({ bin: command, home, dshProfile: 'lark-bot' })).toMatchObject({ ok: true });
    const headless = new DshAdapter({ command, args: ['--profile', safeProfileName('lark-bot')] });
    expect(await collect(headless.run(options('hello')))).toMatchObject([
      { type: 'system' }, { type: 'final_text', content: 'tok0 tok1 tok2' }, { type: 'done', terminationReason: 'normal' },
    ]);
  }, 60_000);

  it('starts from the package as it is published', async () => {
    await adapter.dispose();
    const { stdout } = await promisify(execFile)('npm', ['pack', '--json', '--offline', '--ignore-scripts', '--pack-destination', root]);
    const [{ filename }] = JSON.parse(stdout) as [{ filename: string }];
    await promisify(execFile)('tar', ['-xzf', join(root, filename), '-C', root]);
    const { ownPackageInfo } = await import('../../src/platform/own-package.js');
    const installed = { ...ownPackageInfo(), root: join(root, 'package') };
    vi.resetModules();
    vi.doMock('../../src/platform/own-package.js', () => ({ PACKAGE_NAME: 'lark-bot', ownPackageInfo: () => installed }));
    adapter = create((await import('../../src/adapters/dsh/index.js')).dsh);
    expect(textOf(await collect(adapter.run(options('hello'))))).toBe('tok0 tok1 tok2 ');
    expect(realpathSync(dshFile('profiles', 'lark-bot-sdk', 'node_modules', 'lark-bot'))).toBe(realpathSync(installed.root));
  }, 60_000);
});
