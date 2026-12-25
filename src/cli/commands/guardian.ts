import { loadRuntimeEnv, type RuntimeEnv } from '../../config/env.js';
import {
  guardianLayoutFor,
  buildGuardianService,
} from '../../guardian/service.js';
import {
  channelHealthLabel,
  heartbeatAgeMs,
  isHeartbeatFresh,
  readHeartbeat,
} from '../../guardian/heartbeat.js';
import {
  installGuardian,
  uninstallGuardian,
  type InstallResult,
} from '../../guardian/install.js';
import {
  findGuardianProcess,
  findProfileProcess,
  type ProfileProcess,
} from '../../guardian/process.js';
import {
  guardianStatePath,
  loadGuardianState,
  newGuardianState,
} from '../../guardian/state.js';
import { readServiceEnv } from '../../service/env-snapshot.js';

export interface GuardianCommandOptions {
  profile?: string;
}

export interface GuardianStatusDeps {
  findGuardianProcess?: () => Promise<ProfileProcess | undefined>;
}

function envWithOverrides(options: GuardianCommandOptions): RuntimeEnv {
  const env = loadRuntimeEnv(process.env);
  if (options.profile) env.guardianProfile = options.profile;
  return env;
}

function printLines(lines: readonly string[]): void {
  process.stdout.write(`${lines.join('\n')}\n`);
}

/**
 * The guardian works with the same agents as the bot, so it needs what the
 * service of the bot took from the user's shell. Its own settings come first.
 */
async function loadBotEnv(options: GuardianCommandOptions): Promise<void> {
  const env = envWithOverrides(options);
  const { profile } = await loadGuardianState(guardianStatePath(env.home), newGuardianState(env.guardianProfile));
  const { paths } = guardianLayoutFor(env, profile);
  process.env = { ...await readServiceEnv(paths.serviceEnvFile(profile)), ...process.env };
}

/** Run the guardian in the foreground (the system service entry point). */
export async function runGuardian(
  options: GuardianCommandOptions = {},
): Promise<void> {
  await loadBotEnv(options);
  const env = envWithOverrides(options);
  if (env.guardianDisabled) {
    printLines(['安全网守护已禁用（LARK_BOT_GUARDIAN_DISABLED=1），进程退出。']);
    return;
  }
  const service = await buildGuardianService(env);
  await service.start();
  printLines([
    `安全网守护运行中（pid=${process.pid}，profile=${service.snapshot().profile}）。`,
    '机器人正常运行时保持静默；它下线后自动接管飞书通道，等待 /safemode 控制信号。',
  ]);
  await waitForShutdown();
  await service.stop();
}

/** Install the guardian as a system-level resident service. */
export async function installGuardianCommand(
  options: GuardianCommandOptions = {},
): Promise<void> {
  const env = envWithOverrides(options);
  const result = await installGuardian({ env, ...(options.profile ? { profile: options.profile } : {}) });
  printResult(result);
  if (!result.ok) process.exitCode = 1;
}

export async function uninstallGuardianCommand(
  options: GuardianCommandOptions = {},
): Promise<void> {
  const env = envWithOverrides(options);
  const result = await uninstallGuardian({ env });
  printResult(result);
}

/** Print a human-readable guardian status without starting the service. */
export async function statusGuardianCommand(
  options: GuardianCommandOptions = {},
  deps: GuardianStatusDeps = {},
): Promise<void> {
  const env = envWithOverrides(options);
  const state = await loadGuardianState(guardianStatePath(env.home), newGuardianState(env.guardianProfile));
  const layout = guardianLayoutFor(env, state.profile);
  const heartbeat = await readHeartbeat(layout.heartbeatFile);
  const processFound = await findProfileProcess(state.profile);
  const guardianProcess = await (deps.findGuardianProcess ?? findGuardianProcess)();
  const up =
    isHeartbeatFresh(heartbeat, env.guardianStaleMs) || processFound !== undefined;
  printLines([
    '安全网守护状态',
    '---------------',
    `模式：${state.mode}`,
    `profile：${state.profile}`,
    `机器人是否在线：${up ? '是' : '否'}${processFound ? `（pid ${processFound.pid}）` : ''}`,
    `心跳龄：${heartbeat ? `${heartbeatAgeMs(heartbeat)}ms` : '无'}`,
    `飞书通道：${channelHealthLabel(heartbeat?.channel)}`,
    `已观察过机器人运行：${state.profileSeenUp ? '是' : '否'}`,
    guardianProcess === undefined
      ? '守护进程 pid：未发现（无法唯一证明 resident guardian 身份）'
      : `守护进程 pid：${guardianProcess.pid}`,
    `状态文件：${layout.stateFile}`,
    `心跳文件：${layout.heartbeatFile}`,
  ]);
}

function printResult(result: InstallResult): void {
  for (const message of result.messages) {
    process.stdout.write(`${message}\n`);
  }
}

function waitForShutdown(): Promise<void> {
  return new Promise((resolve) => {
    // The guardian service's poll timer is unref'd (so embedding and tests do
    // not pin the process), therefore the foreground service entry must hold
    // the event loop itself until SIGINT / SIGTERM arrives; otherwise Node
    // drains the loop and exits with an unsettled top-level await.
    const keepAlive = setInterval(() => {}, 2 ** 31 - 1);
    const shutdown = (): void => {
      clearInterval(keepAlive);
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      resolve();
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });
}
