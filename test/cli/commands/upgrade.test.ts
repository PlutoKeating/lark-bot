import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runUpgrade } from '../../../src/cli/commands/upgrade.js';
import { BotFleetStore } from '../../../src/bot/fleet-store.js';
import { resolveAppPaths, type AppPaths } from '../../../src/config/app-paths.js';
import { loadUpgradeState } from '../../../src/upgrade/state.js';
import { guardianServiceFilePath } from '../../../src/guardian/install.js';

const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'lark-bot-upgrade-'));
  tempDirs.push(home);
  return home;
}

/** What an installation leaves behind. */
async function installFakePackage(larkHome: string, version: string, name = 'lark-bot'): Promise<void> {
  const manifest = join(resolveAppPaths(larkHome).appDir, 'node_modules', 'hailit', 'package.json');
  await mkdir(join(manifest, '..'), { recursive: true });
  await writeFile(manifest, JSON.stringify({ name, version }), 'utf8');
}

interface Harness {
  out: string[];
  larkHome: string;
  guardianRoot: string;
  stateFile: string;
  install: ReturnType<typeof vi.fn>;
  installGuardian: ReturnType<typeof vi.fn>;
  restartGuardian: ReturnType<typeof vi.fn>;
  restartProfile: ReturnType<typeof vi.fn>;
  restartService: ReturnType<typeof vi.fn>;
  uninstallGuardian: ReturnType<typeof vi.fn>;
  runDoctor: ReturnType<typeof vi.fn>;
}

function makeHarness(): Harness {
  const out: string[] = [];
  const install = vi.fn(async (paths: AppPaths, spec: string) => {
    await installFakePackage(paths.root, spec.slice(spec.lastIndexOf('@') + 1));
  });
  const installGuardian = vi.fn().mockResolvedValue({
    ok: true,
    messages: ['守护状态已写入 /tmp/guardian.json'],
  });
  const restartGuardian = vi.fn().mockResolvedValue({ ok: true, message: 'guardian 已重启' });
  const restartProfile = vi.fn().mockResolvedValue({ ok: true, message: 'profile 已重启' });
  const runDoctor = vi.fn().mockResolvedValue({
    lines: ['hailit doctor', 'version: 0.11.0', 'config: missing'],
    critical: false,
  });
  return {
    out,
    larkHome: '',
    guardianRoot: '',
    stateFile: '',
    install,
    installGuardian,
    restartGuardian,
    restartProfile,
    restartService: vi.fn().mockResolvedValue({ installed: false, restarted: false, detail: 'not installed' }),
    uninstallGuardian: vi.fn().mockResolvedValue({ ok: true, messages: ['guardian 已移除'] }),
    runDoctor,
  };
}

async function runWith(
  harness: Harness,
  options: Parameters<typeof runUpgrade>[0] = {},
): Promise<void> {
  await runUpgrade({
    env: { LARK_BOT_HOME: harness.larkHome },
    ...(harness.guardianRoot ? { guardianRoot: harness.guardianRoot } : {}),
    output: (text) => harness.out.push(text),
    installFn: harness.install,
    installGuardianFn: harness.installGuardian,
    restartGuardianFn: harness.restartGuardian,
    restartProfileFn: harness.restartProfile,
    restartServiceFn: harness.restartService,
    uninstallGuardianFn: harness.uninstallGuardian,
    runDoctorFn: harness.runDoctor,
    listProcessesFn: async () => [],
    ...options,
  });
}

/** Create a fake guardian service entry so detection reports it installed. */
async function installFakeGuardian(root: string): Promise<void> {
  const file = guardianServiceFilePath(process.platform, root);
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, '# fake guardian unit', 'utf8');
}

describe('lark-bot upgrade', () => {
  it.each(['0.10.2', '0.11.0'])('brings back an installed service that no longer runs (installed %s)', async (installed) => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, installed);
    harness.guardianRoot = await makeHome();
    await installFakeGuardian(harness.guardianRoot);
    harness.restartService.mockResolvedValue({ installed: true, restarted: true, detail: 'active' });

    await runWith(harness, { yes: true, restart: true, fetchLatestFn: async () => '0.11.0' });

    expect(harness.restartProfile).not.toHaveBeenCalled();
    expect(harness.restartService).toHaveBeenCalledWith('default', expect.anything());
    expect(harness.out.join('')).toContain('已重新启动后台服务');
  });

  it('finishes the upgrade when the service cannot be brought back', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');
    harness.restartService.mockRejectedValue(new Error('unit missing'));

    await runWith(harness, { yes: true, restart: true, fetchLatestFn: async () => '0.11.0' });

    expect(harness.out.join('')).toContain('后台服务未能启动：unit missing');
  });

  it('--check reports versions and running state without changing anything', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');

    await runWith(harness, {
      check: true,
      fetchLatestFn: async () => '0.11.0',
    });

    const joined = harness.out.join('');
    expect(joined).toContain('已安装: 0.10.2');
    expect(joined).toContain('npm 最新: 0.11.0');
    expect(harness.install).not.toHaveBeenCalled();
    expect(harness.installGuardian).not.toHaveBeenCalled();
    expect(harness.runDoctor).toHaveBeenCalled();
    expect(harness.runDoctor).toHaveBeenCalledWith(
      expect.objectContaining({ profile: 'default' }),
    );
  });

  it('upgrades package + guardian and records the change for rollback', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');

    await runWith(harness, {
      yes: true,
      fetchLatestFn: async () => '0.12.0',
    });

    expect(harness.install).toHaveBeenCalledWith(expect.anything(), 'hailit@0.12.0', expect.anything());
    expect(harness.installGuardian).toHaveBeenCalledWith(
      expect.objectContaining({ profile: 'default' }),
    );
    expect(harness.runDoctor).toHaveBeenCalledWith(
      expect.objectContaining({ profile: 'default' }),
    );
    const joined = harness.out.join('');
    expect(joined).toContain('✅ 包本体已更新到 0.12.0');
    expect(joined).toContain('回滚命令：npx hailit@latest upgrade --rollback --restart');

    const state = await loadUpgradeState(harness.stateFile);
    expect(state?.lastUpgrade).toMatchObject({
      fromVersion: '0.10.2',
      toVersion: '0.12.0',
      profile: 'default',
      packageSpec: 'hailit@0.12.0',
      guardianInstalled: true,
    });
  });

  it('fails when the installation left another version', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    await installFakePackage(harness.larkHome, '0.10.2');
    harness.install.mockImplementation(async () => undefined);

    await expect(runWith(harness, { yes: true, fetchLatestFn: async () => '0.12.0' })).rejects.toThrow('0.10.2');
    expect(harness.installGuardian).not.toHaveBeenCalled();
  });

  it('changes nothing when the installation fails', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');
    harness.install.mockRejectedValue(new Error('npm failed'));

    await expect(runWith(harness, { yes: true, restart: true, fetchLatestFn: async () => '0.12.0' })).rejects.toThrow('npm failed');
    expect(harness.installGuardian).not.toHaveBeenCalled();
    expect(harness.restartService).not.toHaveBeenCalled();
    expect(await loadUpgradeState(harness.stateFile)).toBeUndefined();
  });

  it('says what to run when nothing was installed yet', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    await expect(runWith(harness, { yes: true, fetchLatestFn: async () => '0.12.0' })).rejects.toThrow('setup');
  });

  it('restarts every bot of the computer, the one it was asked for last, and leaves a stopped one alone', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');
    const fleet = new BotFleetStore(resolveAppPaths(harness.larkHome).fleetFile);
    for (const name of ['default', 'work', 'stopped']) await fleet.add(name);
    const order: string[] = [];
    harness.restartProfile.mockImplementation(async (name: string) => {
      order.push(name);
      return { ok: true, message: `${name} 已重启` };
    });
    harness.restartService.mockImplementation(async (name: string) => {
      order.push(name);
      return { installed: true, restarted: false, suppressed: true, detail: 'intentionally stopped' };
    });
    const cli = 'node /home/x/node_modules/hailit/dist/cli.js start';

    await runWith(harness, {
      yes: true, restart: true, fetchLatestFn: async () => '0.12.0',
      listProcessesFn: async () => [{ pid: 1, cmdline: cli }, { pid: 2, cmdline: `${cli} --profile work` }],
    });

    expect(order).toEqual(['stopped', 'work', 'default']);
    expect(harness.out.join('')).not.toContain('后台服务（stopped）');
    expect((await loadUpgradeState(harness.stateFile))?.lastUpgrade.pendingRestart).toBe(false);
  });

  it('goes back for the bot that the guardian watches when none is named', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.guardianRoot = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.12.0');
    await installFakeGuardian(harness.guardianRoot);
    await writeFile(join(harness.larkHome, 'guardian.json'), JSON.stringify({ schemaVersion: 1, profile: 'work' }));
    await writeFile(harness.stateFile, JSON.stringify({
      schemaVersion: 1,
      lastUpgrade: { at: '2026-08-15T23:00:00.000Z', fromVersion: '0.10.2', toVersion: '0.12.0', profile: 'work', packageSpec: 'hailit@0.12.0', guardianInstalled: true, pendingRestart: false },
    }));
    harness.install.mockImplementation(async () => installFakePackage(harness.larkHome, '0.10.2'));
    await runWith(harness, { yes: true, rollback: true });
    expect(harness.runDoctor).toHaveBeenCalledWith(expect.objectContaining({ profile: 'work' }));
    expect((await loadUpgradeState(harness.stateFile))?.lastUpgrade).toMatchObject({ profile: 'work', toVersion: '0.10.2' });
  });

  it('finishes an update whose package the worker already replaced', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.guardianRoot = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.12.0');
    await installFakeGuardian(harness.guardianRoot);
    const lastUpgrade = {
      at: '2026-08-15T23:00:00.000Z', fromVersion: '0.10.2', toVersion: '0.12.0', profile: 'default',
      packageSpec: 'hailit@0.12.0', guardianInstalled: true, pendingRestart: true,
    };
    await writeFile(harness.stateFile, JSON.stringify({ schemaVersion: 1, lastUpgrade }));

    await runWith(harness, { yes: true, restart: true, packageSpec: 'hailit@0.12.0' });

    expect(harness.install).not.toHaveBeenCalled();
    // The guardian goes on watching the bot it was set up for.
    expect(harness.installGuardian).toHaveBeenCalledWith(expect.not.objectContaining({ profile: expect.anything() }));
    expect(harness.restartGuardian).toHaveBeenCalled();
    expect((await loadUpgradeState(harness.stateFile))?.lastUpgrade).toEqual({ ...lastUpgrade, pendingRestart: false });
  });

  it.each([
    { rollback: true, restart: true }, { rollback: true, restart: false }, { packageSpec: 'lark-bot@0.1.0', restart: true },
  ])('takes the guardian along on the way back to 0.1.0, which has none (%o)', async (options) => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.guardianRoot = await makeHome();
    await installFakePackage(harness.larkHome, '0.2.0');
    await installFakeGuardian(harness.guardianRoot);
    await writeFile(join(harness.larkHome, 'upgrade-state.json'), JSON.stringify({
      schemaVersion: 1,
      lastUpgrade: { at: '2026-08-15T23:00:00.000Z', fromVersion: '0.1.0', toVersion: '0.2.0', profile: 'default', packageSpec: 'lark-bot@0.2.0' },
    }));

    await runWith(harness, { yes: true, ...options });

    expect(harness.install).toHaveBeenCalledWith(expect.anything(), 'lark-bot@0.1.0', expect.anything());
    expect(harness.installGuardian).not.toHaveBeenCalled();
    expect(harness.uninstallGuardian).toHaveBeenCalledTimes(options.restart ? 1 : 0);
    if (!options.restart) expect(harness.out.join('')).toContain('guardian uninstall');
  });

  it('reports up-to-date without touching anything', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.guardianRoot = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.11.0');
    await installFakeGuardian(harness.guardianRoot);

    await runWith(harness, {
      yes: true,
      fetchLatestFn: async () => '0.11.0',
    });

    expect(harness.out.join('')).toContain('已是最新');
    expect(harness.install).not.toHaveBeenCalled();
    expect(harness.installGuardian).not.toHaveBeenCalled();
  });

  it('aborts without --yes when confirmation is declined', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');

    await runWith(harness, {
      confirmFn: async () => false,
      fetchLatestFn: async () => '0.12.0',
    });

    expect(harness.out.join('')).toContain('已取消');
    expect(harness.install).not.toHaveBeenCalled();
    expect(harness.installGuardian).not.toHaveBeenCalled();
  });

  it('aborts when npm latest is unreachable without --force', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');

    await runWith(harness, { yes: true, fetchLatestFn: async () => undefined });

    expect(harness.out.join('')).toContain('无法获取 npm 最新版本');
    expect(harness.install).not.toHaveBeenCalled();
  });

  it('--force proceeds with the running package version when offline', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');

    await runWith(harness, {
      yes: true,
      force: true,
      fetchLatestFn: async () => undefined,
    });

    // own.version is the repo's package.json version (0.11.0 in tests).
    const spec = harness.install.mock.calls[0]?.[1];
    expect(spec).toMatch(/^hailit@/);
    expect(harness.installGuardian).toHaveBeenCalled();
  });

  it('--rollback reinstalls the previously recorded version', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.11.0');
    await writeFile(
      harness.stateFile,
      JSON.stringify({
        schemaVersion: 1,
        lastUpgrade: {
          at: '2026-08-15T23:00:00.000Z',
          fromVersion: '0.10.2',
          toVersion: '0.11.0',
          profile: 'default',
          packageSpec: 'hailit@0.11.0',
          guardianInstalled: true,
        },
      }),
      'utf8',
    );

    await runWith(harness, { yes: true, rollback: true });

    expect(harness.install).toHaveBeenCalledWith(expect.anything(), 'hailit@0.10.2', expect.anything());
    const state = await loadUpgradeState(harness.stateFile);
    expect(state?.lastUpgrade.toVersion).toBe('0.10.2');
  });

  it('warns when the profile process is running and --restart is not given', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');

    await runWith(harness, {
      yes: true,
      fetchLatestFn: async () => '0.12.0',
      listProcessesFn: async () => [
        {
          pid: 4242,
          cmdline: 'node /home/x/node_modules/hailit/dist/cli.js start --profile default',
        },
      ],
    });

    expect(harness.out.join('')).toContain('service restart --profile default（pid 4242）');
    expect(harness.restartProfile).not.toHaveBeenCalled();
    const state = await loadUpgradeState(harness.stateFile);
    expect(state?.lastUpgrade.pendingRestart).toBe(true);
  });

  it('--restart triggers the guardian and profile restart helpers', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');

    await runWith(harness, {
      yes: true,
      restart: true,
      fetchLatestFn: async () => '0.12.0',
      listProcessesFn: async () => [
        {
          pid: 4242,
          cmdline: 'node /home/x/node_modules/hailit/dist/cli.js start --profile default',
        },
      ],
    });

    expect(harness.restartGuardian).toHaveBeenCalled();
    expect(harness.restartProfile).toHaveBeenCalled();
    const state = await loadUpgradeState(harness.stateFile);
    expect(state?.lastUpgrade.pendingRestart).toBe(false);
  });

  it('restarts every bot with its own environment', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');
    const fleet = new BotFleetStore(join(harness.larkHome, 'fleet.json'));
    await fleet.load();
    await fleet.add('second');
    await mkdir(join(harness.larkHome, 'service'), { recursive: true });
    await writeFile(join(harness.larkHome, 'service', 'second.env'), 'LARK_BOT_WORKSPACE="/second"\nLARK_BOT_APP_SECRET="stale"\n');
    await runWith(harness, {
      env: { LARK_BOT_HOME: harness.larkHome, LARK_BOT_WORKSPACE: '/first', LARK_BOT_APP_ID: 'first', PATH: '/bin' },
      yes: true,
      restart: true,
      fetchLatestFn: async () => '0.12.0',
      listProcessesFn: async () => ['default', 'second'].map((profile, index) => ({
        pid: 4242 + index, cmdline: `node /home/x/node_modules/hailit/dist/cli.js start --profile ${profile}`,
      })),
    });
    const envOf = (name: string): NodeJS.ProcessEnv =>
      harness.restartProfile.mock.calls.find(([profile]) => profile === name)![1].env;
    expect(envOf('default').LARK_BOT_WORKSPACE).toBe('/first');
    expect(envOf('second')).toMatchObject({ LARK_BOT_HOME: harness.larkHome, LARK_BOT_WORKSPACE: '/second', PATH: '/bin' });
    expect(envOf('second')).not.toHaveProperty('LARK_BOT_APP_ID');
    expect(envOf('second')).not.toHaveProperty('LARK_BOT_APP_SECRET');
  });

  it('records rollback state and completes doctor before a managed restart can terminate the caller cgroup', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');
    harness.restartProfile.mockImplementation(async () => {
      expect(harness.runDoctor).toHaveBeenCalledOnce();
      expect((await loadUpgradeState(harness.stateFile))?.lastUpgrade.toVersion).toBe('0.12.0');
      return { ok: true, message: 'profile 已重启' };
    });

    await runWith(harness, {
      yes: true,
      restart: true,
      fetchLatestFn: async () => '0.12.0',
      listProcessesFn: async () => [{
        pid: 4242,
        cmdline: 'node /home/x/node_modules/hailit/dist/cli.js start --profile default',
      }],
    });

    expect(harness.restartProfile).toHaveBeenCalledOnce();
  });

  it('fails the upgrade and preserves pendingRestart when an explicit profile reload fails', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');
    harness.restartProfile.mockResolvedValue({ ok: false, message: 'profile 重启失败' });

    await expect(runWith(harness, {
      yes: true,
      restart: true,
      fetchLatestFn: async () => '0.12.0',
      listProcessesFn: async () => [{
        pid: 4242,
        cmdline: 'node /home/x/node_modules/hailit/dist/cli.js start --profile default',
      }],
    })).rejects.toThrow('没能重启：default');

    expect((await loadUpgradeState(harness.stateFile))?.lastUpgrade.pendingRestart).toBe(true);
  });

  it('--no-guardian skips the guardian install', async () => {
    const harness = makeHarness();
    harness.larkHome = await makeHome();
    harness.stateFile = join(harness.larkHome, 'upgrade-state.json');
    await installFakePackage(harness.larkHome, '0.10.2');

    await runWith(harness, {
      yes: true,
      guardian: false,
      fetchLatestFn: async () => '0.12.0',
    });

    expect(harness.install).toHaveBeenCalled();
    expect(harness.installGuardian).not.toHaveBeenCalled();
    expect(harness.out.join('')).toContain('已跳过 guardian（--no-guardian）');
  });
});
