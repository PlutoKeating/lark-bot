import { mkdtemp, rm, readFile, stat, writeFile, mkdir, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { resolveAppPaths } from '../../src/config/app-paths.js';
import { ownPackageInfo } from '../../src/platform/own-package.js';
import { ServiceManager } from '../../src/service/manager.js';
import type {
  ServiceController,
  ServicePlatform,
  ServiceSpec,
  ServiceStatus,
} from '../../src/service/types.js';

class FakeController implements ServiceController {
  readonly platform: ServicePlatform = 'linux-systemd';
  calls: string[] = [];
  lastSpec: ServiceSpec | undefined;
  private state: ServiceStatus = {
    name: 'hailit',
    platform: this.platform,
    installed: false,
    autostartEnabled: false,
    state: 'stopped',
    detail: 'inactive',
    pid: undefined,
    restarts: undefined,
  };

  async installAndStart(spec: ServiceSpec): Promise<void> {
    this.lastSpec = spec;
    this.calls.push(`install:${spec.profile}`);
    this.state = {
      ...this.state,
      installed: true,
      autostartEnabled: true,
      state: 'running',
      detail: 'active',
    };
  }

  async start(spec: ServiceSpec): Promise<void> {
    this.calls.push(`start:${spec.profile}`);
    this.state = { ...this.state, state: 'running', detail: 'active' };
  }

  async stop(spec: ServiceSpec): Promise<void> {
    this.calls.push(`stop:${spec.profile}`);
    this.state = { ...this.state, state: 'stopped', detail: 'inactive' };
  }

  async restart(spec: ServiceSpec): Promise<void> {
    this.calls.push(`restart:${spec.profile}`);
    this.state = { ...this.state, state: 'running', detail: 'active' };
  }

  async uninstall(spec: ServiceSpec): Promise<void> {
    this.calls.push(`uninstall:${spec.profile}`);
    this.state = {
      ...this.state,
      installed: false,
      autostartEnabled: false,
      state: 'stopped',
      detail: 'missing',
    };
  }

  async status(): Promise<ServiceStatus> {
    this.calls.push('status');
    return this.state;
  }
}

/** A data directory that already holds the installed package. */
async function installedHome(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lark-bot-manager-'));
  const dist = join(root, 'app', 'node_modules', 'hailit', 'dist');
  await mkdir(dist, { recursive: true });
  await writeFile(join(dist, 'cli.js'), '');
  return root;
}

async function savedIntent(root: string): Promise<unknown> {
  return JSON.parse(await readFile(resolveAppPaths(root).serviceIntentFile('default'), 'utf8'));
}

describe('ServiceManager', () => {
  it('install writes the env snapshot and delegates to the controller', async () => {
    const root = await installedHome();
    const controller = new FakeController();
    const manager = new ServiceManager({
      profile: 'default',
      paths: resolveAppPaths(root),
      env: { LARK_BOT_APP_SECRET: 'sk-secret', LARK_BOT_RETENTION_MSGS: '7' },
      controller,
    });

    try {
      const status = await manager.install();
      expect(status.state).toBe('running');
      expect(controller.calls).toContain('install:default');
      expect(controller.lastSpec).toMatchObject({
        nodePath: process.execPath,
        cliJsPath: join(root, 'lark-bot', 'dist', 'cli.js'),
        envFile: join(root, 'service', 'default.env'),
      });
      const envFile = await readFile(join(root, 'service', 'default.env'), 'utf8');
      expect(envFile).toContain('LARK_BOT_RETENTION_MSGS="7"');
      // It lives in the configuration, where it can be changed.
      expect(envFile).not.toContain('sk-secret');
      const metadata = JSON.parse(
        await readFile(join(root, 'service', 'default.json'), 'utf8'),
      ) as { profile: string; platform: string; version: string };
      expect(metadata).toMatchObject({
        profile: 'default',
        platform: 'linux-systemd',
        version: ownPackageInfo().version,
      });
      expect((await stat(join(root, 'service', 'default.json'))).mode & 0o777).toBe(0o600);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('remembers which services an installer set up, whatever restarts or repairs them later', async () => {
    for (const [first, then, packaged] of [['1', undefined, true], [undefined, '1', false]] as const) {
      const root = await installedHome();
      const install = (installer: string | undefined) => new ServiceManager({
        profile: 'default', paths: resolveAppPaths(root), env: { HOME: root, HAILIT_INSTALLER: installer }, controller: new FakeController(),
      }).install();
      try {
        await install(first);
        await install(then);
        expect(JSON.parse(await readFile(join(root, 'service', 'default.json'), 'utf8'))).toMatchObject({ packaged });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it('keeps the key of a provider when the terminal that restarts the service does not have it', async () => {
    const root = await installedHome();
    const envFile = join(root, 'service', 'default.env');
    const managerWith = (env: NodeJS.ProcessEnv): ServiceManager => new ServiceManager({
      profile: 'default', paths: resolveAppPaths(root), env: { HOME: root, ...env }, controller: new FakeController(),
    });
    try {
      await managerWith({ ACME_API_KEY: 'key' }).install();
      // What 0.1.0 wrote there must not come back either.
      await writeFile(envFile, `${await readFile(envFile, 'utf8')}LARK_BOT_APP_SECRET="old"\n`);
      await managerWith({}).install();
      const text = await readFile(envFile, 'utf8');
      expect(text).toContain('ACME_API_KEY="key"');
      expect(text).not.toContain('LARK_BOT_APP_SECRET');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('restart refuses when the service is not installed yet', async () => {
    const root = await installedHome();
    const manager = new ServiceManager({
      paths: resolveAppPaths(root),
      controller: new FakeController(),
    });
    try {
      await expect(manager.restart()).rejects.toThrow(/service install/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('stop delegates to the controller', async () => {
    const root = await installedHome();
    const controller = new FakeController();
    const manager = new ServiceManager({
      paths: resolveAppPaths(root),
      controller,
    });
    try {
      await manager.install();
      const originalStop = controller.stop.bind(controller);
      controller.stop = vi.fn().mockImplementation(async (spec: ServiceSpec) => {
        expect(await savedIntent(root)).toMatchObject({ desiredState: 'stopped' });
        await originalStop(spec);
      });
      const status = await manager.stop();
      expect(status.state).toBe('stopped');
      expect(controller.calls).toContain('stop:default');
      expect(await savedIntent(root)).toMatchObject({ desiredState: 'stopped' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('serializes concurrent lifecycle mutations with a profile lock', async () => {
    const root = await installedHome();
    const controller = new FakeController();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    controller.installAndStart = vi.fn().mockImplementation(async () => blocked);
    const manager = new ServiceManager({
      paths: resolveAppPaths(root),
      controller,
    });
    try {
      const first = manager.install();
      while (!(controller.installAndStart as ReturnType<typeof vi.fn>).mock.calls.length) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      await expect(manager.install()).rejects.toThrow(/生命周期操作正在执行/);
      release();
      await first;
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('takes over a lock left long ago, even when its pid is in use again', async () => {
    const root = await installedHome();
    const paths = resolveAppPaths(root);
    const manager = new ServiceManager({
      paths,
      controller: new FakeController(),
    });
    const lock = paths.serviceLockDir('default');
    try {
      await mkdir(lock, { recursive: true });
      await writeFile(join(lock, 'owner.json'), JSON.stringify({
        pid: process.pid, startedAt: new Date(Date.now() - 6 * 60_000).toISOString(),
      }));
      expect((await manager.install()).state).toBe('running');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps saved values when the service is changed from a sparse shell', async () => {
    const root = await installedHome();
    const paths = resolveAppPaths(root);
    await mkdir(paths.serviceDir, { recursive: true });
    await writeFile(paths.serviceEnvFile('default'), 'LARK_BOT_OPENCODE_COMMAND="/opt/opencode"\nLARK_BOT_REPLY_LANG="zh"\n');
    try {
      await new ServiceManager({
        paths, env: { LARK_BOT_TENANT: 'lark' }, controller: new FakeController(),
      }).install();
      const envFile = await readFile(paths.serviceEnvFile('default'), 'utf8');
      expect(envFile).toContain('LARK_BOT_OPENCODE_COMMAND="/opt/opencode"');
      expect(envFile).toContain('LARK_BOT_REPLY_LANG="zh"');
      expect(envFile).toContain('LARK_BOT_TENANT="lark"');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('says what to run when the package was never installed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-manager-'));
    const controller = new FakeController();
    try {
      await expect(new ServiceManager({ paths: resolveAppPaths(root), env: {}, controller }).install())
        .rejects.toThrow('npx hailit@latest setup --profile default');
      expect(controller.calls).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('uninstalls after the installed package has disappeared', async () => {
    const root = await installedHome();
    const controller = new FakeController();
    const manager = new ServiceManager({ paths: resolveAppPaths(root), env: {}, controller });
    try {
      await manager.install();
      await rm(join(root, 'app'), { recursive: true });
      await manager.uninstall();
      expect(controller.calls).toContain('uninstall:default');
      expect(await manager.readMetadata()).toBeUndefined();
      expect(await savedIntent(root)).toMatchObject({ desiredState: 'stopped' });
      await expect(access(join(root, 'service', 'default.env'))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses to install over an unmanaged foreground profile process', async () => {
    const root = await installedHome();
    const manager = new ServiceManager({
      paths: resolveAppPaths(root),
      controller: new FakeController(),
      findProcess: async () => ({ pid: 4242, cmdline: 'node cli.js start --profile default' }),
    });
    try {
      await expect(manager.install()).rejects.toThrow(/pid 4242/);
      expect(await manager.readMetadata()).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('takes along the variables the agents depend on, and nothing else of the shell', async () => {
    const root = await installedHome();
    const manager = new ServiceManager({
      paths: resolveAppPaths(root),
      env: { OPENCODE_CONFIG: '/team/opencode.json', ANTHROPIC_API_KEY: 'provider-secret', UNRELATED: 'ignored' },
      controller: new FakeController(),
    });
    try {
      await manager.install();
      const envFile = await readFile(join(root, 'service', 'default.env'), 'utf8');
      expect(envFile).toContain('OPENCODE_CONFIG="/team/opencode.json"');
      expect(envFile).toContain('ANTHROPIC_API_KEY="provider-secret"');
      expect(envFile).not.toContain('UNRELATED');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('restarts for the guardian only what is installed and was not stopped', async () => {
    const root = await installedHome();
    const controller = new FakeController();
    const manager = new ServiceManager({ paths: resolveAppPaths(root), env: {}, controller });
    try {
      expect(await manager.restartManaged()).toEqual({ installed: false, suppressed: false });
      await manager.install();
      expect(await manager.restartManaged()).toMatchObject({ installed: true, suppressed: false, status: { state: 'running' } });
      await manager.stop();
      expect(await manager.restartManaged()).toEqual({ installed: true, suppressed: true });
      expect(controller.calls.filter((call) => call === 'restart:default')).toHaveLength(1);
      expect(await manager.restartManaged({ respectIntent: false })).toMatchObject({ suppressed: false, status: { state: 'running' } });
      await manager.uninstall();
      expect(await manager.restartManaged()).toEqual({ installed: false, suppressed: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps the platform that installed the service', async () => {
    const root = await installedHome();
    const paths = resolveAppPaths(root);
    await mkdir(paths.serviceDir, { recursive: true });
    try {
      for (const platform of ['linux-systemd', 'linux-portable', 'darwin-launchd', 'win32-task']) {
        await writeFile(paths.serviceMetadataFile('default'), JSON.stringify({ profile: 'default', platform }));
        expect((await new ServiceManager({ paths }).resolveController()).platform).toBe(platform);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('cannot race an intent-aware guardian restart past an in-flight stop', async () => {
    const root = await installedHome();
    const controller = new FakeController();
    const manager = new ServiceManager({
      paths: resolveAppPaths(root),
      controller,
    });
    let entered!: () => void;
    let release!: () => void;
    const stopEntered = new Promise<void>((resolve) => { entered = resolve; });
    const stopBlocked = new Promise<void>((resolve) => { release = resolve; });
    try {
      await manager.install();
      const originalStop = controller.stop.bind(controller);
      controller.stop = vi.fn().mockImplementation(async (spec: ServiceSpec) => {
        entered();
        await stopBlocked;
        await originalStop(spec);
      });
      const stopping = manager.stop();
      await stopEntered;
      await expect(manager.restartManaged()).rejects.toThrow(/生命周期操作正在执行/);
      release();
      await stopping;
      expect(await manager.readIntent()).toMatchObject({ desiredState: 'stopped' });
      expect(controller.calls).not.toContain('restart:default');
    } finally {
      release?.();
      await rm(root, { recursive: true, force: true });
    }
  });
});
