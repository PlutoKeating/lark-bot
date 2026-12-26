import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AGENTS } from '../adapters/index.js';
import type { AppPaths } from '../config/app-paths.js';
import { resolveAppPaths } from '../config/app-paths.js';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { appCli } from '../upgrade/app-install.js';
import { placeServiceEntry, serviceEntry } from '../upgrade/service-entry.js';
import { serviceNameFor, launchdLabelFor } from './command.js';
import {
  readServiceEnv,
  secureWindowsServiceEnv,
  snapshotServiceEnv,
  writeServiceEnv,
} from './env-snapshot.js';
import { isSystemdUserAvailable, SystemdServiceController } from './linux-systemd.js';
import { LaunchdServiceController } from './macos-launchd.js';
import { PortableServiceController } from './portable.js';
import { WindowsTaskServiceController } from './windows-task.js';
import type {
  ServiceController,
  ServicePlatform,
  ServiceSpec,
  ServiceStatus,
} from './types.js';
import {
  findProfileProcess,
  listProcesses,
  matchGuardianProcess,
  type ProfileProcess,
} from '../guardian/process.js';
import { fromInstaller } from '../platform/bundle.js';
import { ownPackageInfo } from '../platform/own-package.js';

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
  /** The version that installed or last restarted the service. */
  version: string;
  /** Set up by an installer, whose removal takes it along. */
  packaged?: boolean;
}

export interface ServiceIntent {
  desiredState: 'running' | 'stopped';
}

export interface ManagedRestartDecision {
  installed: boolean;
  suppressed: boolean;
  status?: ServiceStatus;
}

export interface ServiceManagerDeps {
  profile?: string;
  env?: NodeJS.ProcessEnv;
  paths?: AppPaths;
  controller?: ServiceController;
  findProcess?: (profile: string) => Promise<ProfileProcess | undefined>;
}

/** Owns the background service that runs `hailit start` for one profile. */
export class ServiceManager {
  private readonly profile: string;
  private readonly sourceEnv: NodeJS.ProcessEnv;
  private readonly paths: AppPaths;
  private readonly findProcess: (profile: string) => Promise<ProfileProcess | undefined>;

  constructor(private readonly deps: ServiceManagerDeps = {}) {
    this.profile = deps.profile ?? 'default';
    this.sourceEnv = deps.env ?? process.env;
    this.paths = deps.paths ?? resolveAppPaths();
    this.findProcess = deps.findProcess ?? (
      deps.controller ? async () => undefined : findProfileProcess
    );
  }

  private metadataFile(): string {
    return this.paths.serviceMetadataFile(this.profile);
  }

  async readIntent(): Promise<ServiceIntent | undefined> {
    return readJson<ServiceIntent>(this.paths.serviceIntentFile(this.profile));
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

  private async rejectUnmanagedDuplicate(
    controller: ServiceController,
    spec: ServiceSpec,
  ): Promise<void> {
    const serviceStatus = await controller.status(spec);
    if (serviceStatus.state === 'running') return;
    const process = await this.findProcess(this.profile);
    if (process) {
      // The guardian auto-relaunches the bot when it is down, so the
      // process has no owning terminal for the user to stop. On install/start
      // take over instead of deadlocking on the "stop it in the original
      // terminal" error: stop it and let the managed service
      // begin; the fresh engine heartbeat keeps the guardian in standby.
      if (await this.isGuardianSpawned(process)) {
        await this.stopGuardianSpawnedProcess(process.pid);
        return;
      }
      throw new Error(
        `机器人 ${this.profile} 已经在别处运行（pid ${process.pid}）。请先在原终端停止它，再重试。`,
      );
    }
  }

  /** True when the profile process was spawned by the resident guardian. */
  private async isGuardianSpawned(process: ProfileProcess): Promise<boolean> {
    const ppid = process.ppid;
    if (!ppid) return false;
    const parent = (await listProcesses()).find((entry) => entry.pid === ppid);
    return parent !== undefined && matchGuardianProcess(parent.cmdline);
  }

  /** Best-effort stop of a guardian-spawned profile process (grace, then kill). */
  private async stopGuardianSpawnedProcess(pid: number): Promise<void> {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already gone; nothing to stop.
      return;
    }
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline && isPidAlive(pid)) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!isPidAlive(pid)) return;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }

  private async buildSpec(): Promise<ServiceSpec> {
    const envFile = this.paths.serviceEnvFile(this.profile);
    const inherited = await readServiceEnv(envFile);
    // A terminal without the key of a provider must not take it away from the service.
    const agentKeys = AGENTS.flatMap((agent) => agent.serviceEnv?.({ ...inherited, ...this.sourceEnv }) ?? []);
    return {
      serviceName: serviceNameFor(this.profile),
      label: launchdLabelFor(this.profile),
      profile: this.profile,
      nodePath: process.execPath,
      cliJsPath: serviceEntry(this.paths),
      envFile,
      logFile: this.paths.serviceLogFile(this.profile),
      env: snapshotServiceEnv(this.sourceEnv, agentKeys, inherited),
    };
  }

  private requireApp(): void {
    if (!existsSync(appCli(this.paths))) {
      throw new Error(`还没有安装。请先运行 npx hailit@latest setup --profile ${this.profile}。`);
    }
  }

  async resolveController(): Promise<ServiceController> {
    if (this.deps.controller) return this.deps.controller;
    // An installed service stays with the platform that owns it.
    const platform = (await this.readMetadata())?.platform;
    if (platform === 'darwin-launchd' || (!platform && process.platform === 'darwin')) {
      return new LaunchdServiceController();
    }
    if (platform === 'win32-task' || (!platform && process.platform === 'win32')) {
      return new WindowsTaskServiceController({ scriptDir: this.paths.serviceDir });
    }
    if (platform === 'linux-systemd' || (!platform && await isSystemdUserAvailable())) {
      return new SystemdServiceController();
    }
    return new PortableServiceController({ serviceDir: this.paths.serviceDir });
  }

  async readMetadata(): Promise<ServiceMetadata | undefined> {
    return readJson<ServiceMetadata>(this.metadataFile());
  }

  private async saveMetadata(platform: ServicePlatform): Promise<void> {
    const before = await this.readMetadata();
    const metadata: ServiceMetadata = {
      profile: this.profile, platform, version: ownPackageInfo().version,
      packaged: before ? before.packaged === true : fromInstaller(this.sourceEnv),
    };
    await writeFileAtomic(this.metadataFile(), `${JSON.stringify(metadata)}\n`, { mode: 0o600 });
  }

  private async prepareFiles(spec: ServiceSpec, platform: ServicePlatform): Promise<void> {
    await mkdir(dirname(spec.logFile), { recursive: true });
    await mkdir(dirname(spec.envFile), { recursive: true });
    await placeServiceEntry(this.paths);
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
      this.requireApp();
      await this.rejectUnmanagedDuplicate(controller, spec);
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
      await this.rejectUnmanagedDuplicate(controller, spec);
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
    await this.rejectUnmanagedDuplicate(controller, spec);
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

  /** Atomically check the operator intent and restart under the same profile lock. */
  async restartManaged(options: { respectIntent?: boolean } = {}): Promise<ManagedRestartDecision> {
    return this.withLifecycleLock(async () => {
      const installed = await this.readMetadata() !== undefined;
      if (
        options.respectIntent !== false &&
        (await this.readIntent())?.desiredState === 'stopped'
      ) {
        return { installed, suppressed: true };
      }
      if (!installed) return { installed: false, suppressed: false };
      return { installed: true, suppressed: false, status: await this.restartUnlocked() };
    });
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
