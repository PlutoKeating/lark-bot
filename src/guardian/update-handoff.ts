import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, open, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { resolveAppPaths, type AppPaths } from '../config/app-paths.js';
import { log } from '../core/logger.js';
import { captureOutput } from '../platform/capture-output.js';
import { ownPackageInfo } from '../platform/own-package.js';
import {
  appCli,
  installApp,
  InstallError,
  installedVersion,
  packageSpec,
  type UpdateErrorCode,
} from '../upgrade/app-install.js';
import { saveUpgradeState, upgradeStatePath } from '../upgrade/state.js';

export interface GuardianUpdateRoute {
  chatId: string;
  /** Anchors the report in its topic. */
  messageId?: string;
  threadId?: string;
}

export interface GuardianUpdateWorkerRequest {
  id: string;
  stateFile: string;
  targetVersion: string;
  profile: string;
}

export interface GuardianUpdateState {
  id: string;
  status: 'running' | 'succeeded' | 'failed';
  targetVersion: string;
  profile: string;
  route: GuardianUpdateRoute;
  startedAt: string;
  /** Written by the worker itself, so that a worker that died is told apart from a slow one. */
  workerPid?: number;
  finishedAt?: string;
  errorCode?: UpdateErrorCode;
  error?: string;
  delivered?: boolean;
}

export interface GuardianUpdateHandoffOptions {
  file: string;
  profile: string;
  launch?: (request: GuardianUpdateWorkerRequest) => Promise<void>;
  now?: () => Date;
  id?: () => string;
  runningTimeoutMs?: number;
}

export interface GuardianUpdateWorkerOptions {
  install?: typeof installApp;
  run?: typeof captureOutput;
  paths?: AppPaths;
  delayMs?: number;
  now?: () => Date;
}

export type StartGuardianUpdateResult =
  | { accepted: true; id: string }
  | { accepted: false; reason: 'busy'; id: string; targetVersion: string; startedAt: string };

async function loadState(file: string): Promise<GuardianUpdateState | undefined> {
  try {
    // 0.1.0 leaves only the route, the version and the time, and this version finishes its update.
    return { id: '', status: 'running', ...JSON.parse(await readFile(file, 'utf8')) as Omit<GuardianUpdateState, 'id' | 'status'> };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function saveState(file: string, state: GuardianUpdateState): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFileAtomic(file, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

function workerIsGone(state: GuardianUpdateState): boolean {
  if (state.workerPid === undefined) return false;
  try {
    process.kill(state.workerPid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

function validVersion(value: string): boolean {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value);
}

/** What the finishing steps may take after the new version is in place. */
const FINISH_TIMEOUT_MS = 4 * 60_000;

async function defaultLaunch(request: GuardianUpdateWorkerRequest): Promise<void> {
  const cliPath = join(ownPackageInfo().root, 'dist', 'cli.js');
  // The chat gets a short reason; what npm and the new version really said is here.
  const output = await open(join(dirname(request.stateFile), 'update.log'), 'w', 0o600);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [
      cliPath,
      'guardian-update-worker',
      '--state-file', request.stateFile,
      '--request-id', request.id,
    ], {
      detached: process.platform !== 'win32',
      stdio: ['ignore', output.fd, output.fd],
      windowsHide: true,
    });
    child.once('spawn', () => {
      if (process.platform !== 'win32') child.unref();
      resolve();
    });
    child.once('error', reject);
  }).finally(() => output.close());
}

export async function runGuardianUpdateWorker(
  request: { stateFile: string; id: string },
  options: GuardianUpdateWorkerOptions = {},
): Promise<void> {
  const state = await loadState(request.stateFile);
  if (!state || state.id !== request.id || state.status !== 'running') {
    throw new Error('guardian update request is missing, stale, or already complete');
  }
  if (!validVersion(state.targetVersion)) {
    throw new Error('guardian update request contains an invalid version');
  }
  await saveState(request.stateFile, { ...state, workerPid: process.pid });
  const delayMs = options.delayMs ?? 1_500;
  if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  const paths = options.paths ?? resolveAppPaths();
  const spec = packageSpec(state.targetVersion);
  let failure: Pick<GuardianUpdateState, 'errorCode' | 'error'> | undefined;
  try {
    const fromVersion = installedVersion(paths) ?? 'none';
    if (fromVersion !== state.targetVersion) {
      await (options.install ?? installApp)(paths, spec);
      // The final restart may end this process along with the bot, so what a
      // rollback needs is written first.
      await saveUpgradeState(upgradeStatePath(paths.root), {
        schemaVersion: 1,
        lastUpgrade: {
          at: state.startedAt,
          fromVersion,
          toVersion: state.targetVersion,
          profile: state.profile,
          packageSpec: spec,
          guardianInstalled: true,
          pendingRestart: true,
        },
      });
    }
    // The new version knows itself what else belongs to it: the guardian, the checks and the restart.
    const finished = await (options.run ?? captureOutput)(
      process.execPath,
      [appCli(paths), 'upgrade', '--profile', state.profile, '--yes', '--restart', '--package', spec],
      FINISH_TIMEOUT_MS,
    );
    process.stdout.write(`${finished.stdout}${finished.stderr}`);
    if (finished.code !== 0) {
      failure = { errorCode: 'upgrade-failed', error: `upgrade command exited with code ${finished.code}` };
    }
  } catch (error) {
    log.fail('upgrade', error, { targetVersion: state.targetVersion });
    failure = error instanceof InstallError
      ? { errorCode: error.code, error: `could not install the target version (${error.code})` }
      : { errorCode: 'failed', error: 'update worker stopped with an error' };
  }
  const latest = await loadState(request.stateFile);
  if (!latest || latest.id !== request.id) return;
  // The reloaded bridge may have reconciled and even delivered success while
  // this worker was still unwinding from the restart. Never reopen that terminal
  // result or turn one successful update into duplicate notifications.
  if (latest.status === 'succeeded') return;
  const finished: GuardianUpdateState = {
    ...latest,
    status: failure === undefined ? 'succeeded' : 'failed',
    finishedAt: (options.now ?? (() => new Date()))().toISOString(),
    delivered: false,
    ...failure,
  };
  await saveState(request.stateFile, finished);
}

/**
 * Durable handoff from the live bridge to an update worker that can outlive
 * the bridge process while the guardian keeps the Feishu safety net present.
 */
export class GuardianUpdateHandoff {
  private readonly launch: (request: GuardianUpdateWorkerRequest) => Promise<void>;
  private readonly now: () => Date;
  private readonly id: () => string;
  private startQueue: Promise<void> = Promise.resolve();
  private deliveryQueue: Promise<void> = Promise.resolve();

  constructor(private readonly options: GuardianUpdateHandoffOptions) {
    this.launch = options.launch ?? defaultLaunch;
    this.now = options.now ?? (() => new Date());
    this.id = options.id ?? randomUUID;
  }

  /** The update in progress, if its worker is still alive and within its time. */
  async running(): Promise<GuardianUpdateState | undefined> {
    const state = await loadState(this.options.file);
    return state?.status === 'running' && !this.isOverdue(state) && !workerIsGone(state) ? state : undefined;
  }

  private isOverdue(state: GuardianUpdateState): boolean {
    const age = this.now().getTime() - Date.parse(state.startedAt);
    return !(age <= (this.options.runningTimeoutMs ?? 35 * 60_000));
  }

  async start(
    targetVersion: string,
    route: GuardianUpdateRoute,
  ): Promise<StartGuardianUpdateResult> {
    let release!: () => void;
    const previous = this.startQueue;
    this.startQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await this.startExclusive(targetVersion, route);
    } finally {
      release();
    }
  }

  private async startExclusive(
    targetVersion: string,
    route: GuardianUpdateRoute,
  ): Promise<StartGuardianUpdateResult> {
    const current = await this.running();
    if (current) {
      return {
        accepted: false,
        reason: 'busy',
        id: current.id,
        targetVersion: current.targetVersion,
        startedAt: current.startedAt,
      };
    }
    const id = this.id();
    const state: GuardianUpdateState = {
      id,
      status: 'running',
      targetVersion,
      profile: this.options.profile,
      route,
      startedAt: this.now().toISOString(),
    };
    await saveState(this.options.file, state);
    try {
      await this.launch({
        id,
        stateFile: this.options.file,
        targetVersion,
        profile: this.options.profile,
      });
    } catch (error) {
      await saveState(this.options.file, {
        ...state,
        status: 'failed',
        finishedAt: this.now().toISOString(),
        error: 'failed to start guardian update worker',
        delivered: false,
      });
      throw error;
    }
    return { accepted: true, id };
  }

  /**
   * Resolve the intentional race where a managed service restart terminates
   * its detached worker in the same service cgroup. The freshly loaded
   * package version is authoritative evidence that replacement completed.
   */
  async reconcile(runningVersion: string): Promise<'unchanged' | 'succeeded' | 'failed'> {
    const state = await loadState(this.options.file);
    if (!state || state.status !== 'running') return 'unchanged';
    if (state.targetVersion === runningVersion) {
      await saveState(this.options.file, {
        ...state,
        status: 'succeeded',
        finishedAt: this.now().toISOString(),
        delivered: false,
      });
      return 'succeeded';
    }
    const gone = workerIsGone(state);
    if (gone || this.isOverdue(state)) {
      // The worker records its result as the last thing it does before exiting.
      if ((await loadState(this.options.file))?.status !== 'running') return 'unchanged';
      await saveState(this.options.file, {
        ...state,
        status: 'failed',
        finishedAt: this.now().toISOString(),
        errorCode: 'interrupted',
        error: gone
          ? 'update worker exited without a result'
          : 'update worker did not complete before the recovery deadline',
        delivered: false,
      });
      return 'failed';
    }
    return 'unchanged';
  }

  /** Deliver an update result once; failed delivery remains pending. */
  async deliverResult(
    deliver: (state: GuardianUpdateState) => Promise<void>,
  ): Promise<boolean> {
    let release!: () => void;
    const previous = this.deliveryQueue;
    this.deliveryQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await this.deliverResultExclusive(deliver);
    } finally {
      release();
    }
  }

  private async deliverResultExclusive(
    deliver: (state: GuardianUpdateState) => Promise<void>,
  ): Promise<boolean> {
    const state = await loadState(this.options.file);
    if (!state || state.status === 'running' || state.delivered === true) return false;
    await deliver(state);
    const latest = await loadState(this.options.file);
    if (latest?.id === state.id && latest.status !== 'running') {
      await saveState(this.options.file, { ...latest, delivered: true });
    }
    return true;
  }
}
