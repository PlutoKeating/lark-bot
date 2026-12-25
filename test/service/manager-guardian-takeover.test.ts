import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { resolveAppPaths } from '../../src/config/app-paths.js';
import { appCli } from '../../src/upgrade/app-install.js';
import { ServiceManager } from '../../src/service/manager.js';
import type {
  ServiceController,
  ServicePlatform,
  ServiceSpec,
  ServiceStatus,
} from '../../src/service/types.js';

// Control the process-observation helpers the manager imports so a
// guardian-spawned profile process can be simulated deterministically.
vi.mock('../../src/guardian/process.js', () => ({
  listProcesses: vi.fn(),
  matchGuardianProcess: vi.fn(),
  findProfileProcess: vi.fn(),
}));

// eslint-disable-next-line import/first
import { listProcesses, matchGuardianProcess } from '../../src/guardian/process.js';

class RecordingController implements ServiceController {
  readonly platform: ServicePlatform = 'linux-systemd';
  calls: string[] = [];
  private state: ServiceStatus = {
    name: 'lark-bot',
    platform: this.platform,
    installed: false,
    autostartEnabled: false,
    state: 'stopped',
    detail: 'inactive',
    pid: undefined,
    restarts: undefined,
  };

  async installAndStart(spec: ServiceSpec): Promise<void> {
    this.calls.push(`install:${spec.profile}`);
    this.state = { ...this.state, installed: true, autostartEnabled: true, state: 'running', detail: 'active' };
  }
  async start(spec: ServiceSpec): Promise<void> {
    this.calls.push(`start:${spec.profile}`);
  }
  async stop(spec: ServiceSpec): Promise<void> {
    this.calls.push(`stop:${spec.profile}`);
  }
  async restart(spec: ServiceSpec): Promise<void> {
    this.calls.push(`restart:${spec.profile}`);
  }
  async uninstall(spec: ServiceSpec): Promise<void> {
    this.calls.push(`uninstall:${spec.profile}`);
  }
  async status(): Promise<ServiceStatus> {
    this.calls.push('status');
    return this.state;
  }
}

async function installedHome(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lark-bot-manager-'));
  const cli = appCli(resolveAppPaths(root));
  await mkdir(dirname(cli), { recursive: true });
  await writeFile(cli, '');
  return root;
}

describe('ServiceManager guardian takeover', () => {
  it('stops a guardian-spawned profile process so install can take over', async () => {
    const root = await installedHome();
    const controller = new RecordingController();
    (listProcesses as ReturnType<typeof vi.fn>).mockResolvedValue([
      { pid: 777, cmdline: 'node /home/u/cli.js guardian run --profile default' },
    ]);
    (matchGuardianProcess as ReturnType<typeof vi.fn>).mockReturnValue(true);
    const manager = new ServiceManager({
      paths: resolveAppPaths(root),
      controller,
      findProcess: async () => ({ pid: 4242, ppid: 777, cmdline: 'node cli.js start' }),
    });
    // The process is already gone (ESRCH), so the stop returns without waiting.
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
    });
    try {
      const status = await manager.install();
      expect(status.state).toBe('running');
      expect(controller.calls).toContain('install:default');
      expect(killSpy).toHaveBeenCalledWith(4242, 'SIGTERM');
    } finally {
      killSpy.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('still refuses when the unmanaged process was not spawned by the guardian', async () => {
    const root = await installedHome();
    const controller = new RecordingController();
    (listProcesses as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (matchGuardianProcess as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const manager = new ServiceManager({
      paths: resolveAppPaths(root),
      controller,
      // No ppid -> not a guardian child -> must refuse.
      findProcess: async () => ({ pid: 4242, cmdline: 'node cli.js start' }),
    });
    try {
      await expect(manager.install()).rejects.toThrow(/pid 4242/);
      expect(controller.calls).not.toContain('install:default');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
