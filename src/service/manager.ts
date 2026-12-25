import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AppPaths } from '../config/app-paths.js';
import { resolveAppPaths } from '../config/app-paths.js';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { appCli } from '../upgrade/app-install.js';
import { serviceNameFor, launchdLabelFor } from './command.js';
import {
  readServiceEnv,
  secureWindowsServiceEnv,
  snapshotServiceEnv,
  writeServiceEnv,
} from './env-snapshot.js';
import { isSystemdUserAvailable, SystemdServiceController } from './linux-systemd.js';
import { LaunchdServiceController } from './macos-launchd.js';
import { WindowsTaskServiceController } from './windows-task.js';
import type {
  ServiceController,
  ServicePlatform,
  ServiceSpec,
  ServiceStatus,
} from './types.js';

/** Longer than any lifecycle operation takes. */
const LIFECYCLE_LOCK_MS = 5 * 60_000;

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface ServiceMetadata {
  profile: string;
  platform: ServicePlatform;
}

export interface ServiceIntent {
  desiredState: 'running' | 'stopped';
}

export interface ServiceManagerDeps {
  profile?: string;
  env?: NodeJS.ProcessEnv;
  paths?: AppPaths;
  controller?: ServiceController;
}

/** Owns the background service that runs `lark-bot start` for one profile. */
export class ServiceManager {
  private readonly profile: string;
  private readonly sourceEnv: NodeJS.ProcessEnv;
  private readonly paths: AppPaths;

  constructor(private readonly deps: ServiceManagerDeps = {}) {
    this.profile = deps.profile ?? 'default';
    this.sourceEnv = deps.env ?? process.env;
    this.paths = deps.paths ?? resolveAppPaths();
  }

  private metadataFile(): string {
    return this.paths.serviceMetadataFile(this.profile);
  }

  private async stoppedByUser(): Promise<boolean> {
    const intent = await readJson<ServiceIntent>(this.paths.serviceIntentFile(this.profile));
    return intent?.desiredState === 'stopped';
  }

  private async saveIntent(desiredState: ServiceIntent['desiredState']): Promise<void> {
    await writeFileAtomic(
      this.paths.serviceIntentFile(this.profile),
      `${JSON.stringify({ desiredState })}\n`,
      { mode: 0o600 },
    );
  }

  private async withLifecycleLock<T>(operation: () => Promise<T>): Promise<T> {
    const lockDir = this.paths.serviceLockDir(this.profile);
    await mkdir(dirname(lockDir), { recursive: true });
    try {
      await mkdir(lockDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let ownerPid: number | undefined;
      let startedAt = Date.now();
      try {
        const owner = JSON.parse(await readFile(join(lockDir, 'owner.json'), 'utf8')) as { pid?: unknown; startedAt?: unknown };
        if (typeof owner.pid === 'number') ownerPid = owner.pid;
        if (typeof owner.startedAt === 'string') startedAt = Date.parse(owner.startedAt);
      } catch {
        // A newly created lock may not have written its owner file yet: fail
        // closed rather than stealing an active lifecycle operation.
      }
      // An owner ended by its own restart leaves the lock, and its pid may be reused.
      const expired = Date.now() - startedAt > LIFECYCLE_LOCK_MS;
      if (!expired && (ownerPid === undefined || isPidAlive(ownerPid))) {
        throw new Error('另一个后台服务生命周期操作正在执行，请稍后重试。');
      }
      const staleDir = `${lockDir}.stale-${process.pid}-${Date.now()}`;
      try {
        await rename(lockDir, staleDir);
        await mkdir(lockDir);
        await rm(staleDir, { recursive: true, force: true });
      } catch {
        throw new Error('另一个后台服务生命周期操作正在执行，请稍后重试。');
      }
    }
    try {
      await writeFileAtomic(
        join(lockDir, 'owner.json'),
        `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`,
        { mode: 0o600 },
      );
      return await operation();
    } finally {
      await rm(lockDir, { recursive: true, force: true });
    }
  }

  private async buildSpec(): Promise<ServiceSpec> {
    const envFile = this.paths.serviceEnvFile(this.profile);
    return {
      serviceName: serviceNameFor(this.profile),
      label: launchdLabelFor(this.profile),
      profile: this.profile,
      nodePath: process.execPath,
      cliJsPath: appCli(this.paths),
      envFile,
      logFile: this.paths.serviceLogFile(this.profile),
      env: snapshotServiceEnv(this.sourceEnv, await readServiceEnv(envFile)),
    };
  }

  private requireApp(spec: ServiceSpec): void {
    if (!existsSync(spec.cliJsPath)) {
      throw new Error(`还没有安装。请先运行 npx lark-bot@latest setup --profile ${this.profile}。`);
    }
  }

  async resolveController(): Promise<ServiceController> {
    if (this.deps.controller) return this.deps.controller;
    if (process.platform === 'darwin') return new LaunchdServiceController();
    if (process.platform === 'win32') return new WindowsTaskServiceController({ scriptDir: this.paths.serviceDir });
    if (await isSystemdUserAvailable()) return new SystemdServiceController();
    throw new Error('这台电脑没有可用的 systemd 用户服务，装不了后台服务。请让你自己的进程管理器运行 npx lark-bot@latest start。');
  }

  async readMetadata(): Promise<ServiceMetadata | undefined> {
    return readJson<ServiceMetadata>(this.metadataFile());
  }

  private async saveMetadata(platform: ServicePlatform): Promise<void> {
    await writeFileAtomic(this.metadataFile(), `${JSON.stringify({ profile: this.profile, platform })}\n`, { mode: 0o600 });
  }

  private async prepareFiles(spec: ServiceSpec, platform: ServicePlatform): Promise<void> {
    await mkdir(dirname(spec.logFile), { recursive: true });
    await mkdir(dirname(spec.envFile), { recursive: true });
    await writeServiceEnv(spec.envFile, spec.env);
    if (platform === 'win32-task') {
      try {
        await secureWindowsServiceEnv(spec.envFile);
      } catch (error) {
        await rm(spec.envFile, { force: true });
        throw error;
      }
    }
  }

  async install(): Promise<ServiceStatus> {
    return this.withLifecycleLock(async () => {
      const controller = await this.resolveController();
      const spec = await this.buildSpec();
      this.requireApp(spec);
      await this.prepareFiles(spec, controller.platform);
      await controller.installAndStart(spec);
      await this.saveMetadata(controller.platform);
      await this.saveIntent('running');
      return controller.status(spec);
    });
  }

  async start(): Promise<ServiceStatus> {
    return this.withLifecycleLock(async () => {
      const controller = await this.resolveController();
      const spec = await this.buildSpec();
      const before = await controller.status(spec);
      if (!before.installed) throw new Error('后台服务尚未安装，请先运行 service install。');
      await this.prepareFiles(spec, controller.platform);
      await controller.start(spec);
      await this.saveIntent('running');
      return controller.status(spec);
    });
  }

  async stop(): Promise<ServiceStatus> {
    return this.withLifecycleLock(async () => {
      const controller = await this.resolveController();
      const spec = await this.buildSpec();
      await this.saveIntent('stopped');
      await controller.stop(spec);
      return controller.status(spec);
    });
  }

  private async restartUnlocked(): Promise<ServiceStatus> {
    const controller = await this.resolveController();
    const spec = await this.buildSpec();
    const before = await controller.status(spec);
    if (!before.installed) throw new Error('后台服务尚未安装，请先运行 service install。');
    await this.prepareFiles(spec, controller.platform);
    // A restart asked for in chat may end this process along with the bot.
    await this.saveMetadata(controller.platform);
    await this.saveIntent('running');
    await controller.restart(spec);
    return controller.status(spec);
  }

  async restart(): Promise<ServiceStatus> {
    return this.withLifecycleLock(() => this.restartUnlocked());
  }

  /** Restart an installed service unless somebody stopped it on purpose; undefined when it was left alone. */
  async restartIfWanted(): Promise<ServiceStatus | undefined> {
    return this.withLifecycleLock(async () =>
      await this.readMetadata() === undefined || await this.stoppedByUser() ? undefined : this.restartUnlocked());
  }

  async uninstall(): Promise<ServiceStatus> {
    return this.withLifecycleLock(async () => {
      const controller = await this.resolveController();
      const spec = await this.buildSpec();
      await this.saveIntent('stopped');
      await controller.uninstall(spec);
      await rm(this.metadataFile(), { force: true });
      await rm(spec.envFile, { force: true });
      return controller.status(spec);
    });
  }

  async status(): Promise<ServiceStatus> {
    const controller = await this.resolveController();
    return controller.status(await this.buildSpec());
  }

  async logs(lines = 100): Promise<{ path: string; text: string }> {
    const path = this.paths.serviceLogFile(this.profile);
    try {
      const content = await readFile(path, 'utf8');
      return { path, text: content.split(/\r?\n/).slice(-Math.max(1, lines)).join('\n') };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path, text: '' };
      throw error;
    }
  }
}

async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
