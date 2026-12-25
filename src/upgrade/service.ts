/**
 * Service restart helpers for `lark-bot upgrade`.
 *
 * After the package files are replaced, the safety-net guardian must be
 * restarted so the resident process (and the service entry that launches it)
 * run the new code; systemd / launchd keep the old process alive until told
 * otherwise, and a Windows startup entry only re-launches at next login.
 *
 * Restarting the bots themselves is an explicit opt-in (`--restart`): it
 * interrupts what they are doing. A bot without a background service is
 * stopped and started again detached from its terminal.
 */

import { captureOutput } from '../platform/capture-output.js';
import {
  GUARDIAN_LABEL,
  GUARDIAN_LAUNCHD_LABEL,
  findProfileProcess,
  spawnDetached,
  type DetachedSpawn,
} from '../guardian/process.js';
import { restartInstalledProfileService } from '../service/integration.js';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type RunFn = (
  command: string,
  args: readonly string[],
) => Promise<RunResult>;

async function defaultRun(
  command: string,
  args: readonly string[],
): Promise<RunResult> {
  return captureOutput(command, args, 30_000);
}

export interface RestartGuardianOptions {
  root?: string;
  userOverride?: string;
  run?: RunFn;
}

export interface RestartGuardianResult {
  ok: boolean;
  message: string;
}

export async function restartGuardianService(
  platform: NodeJS.Platform,
  options: RestartGuardianOptions = {},
): Promise<RestartGuardianResult> {
  const run = options.run ?? defaultRun;
  if (platform === 'linux') {
    const result = await run('systemctl', [
      '--user',
      'restart',
      `${GUARDIAN_LABEL}.service`,
    ]);
    return result.code === 0
      ? { ok: true, message: 'guardian 服务已重启（systemctl --user restart）。' }
      : {
          ok: false,
          message: `guardian 服务重启失败（code ${result.code}）。请手动执行：systemctl --user restart ${GUARDIAN_LABEL}.service`,
        };
  }
  if (platform === 'darwin') {
    const uid =
      options.userOverride ?? String(process.getuid?.() ?? 501);
    const label = GUARDIAN_LAUNCHD_LABEL;
    const result = await run('launchctl', [
      'kickstart',
      '-k',
      `gui/${uid}/${label}`,
    ]);
    return result.code === 0
      ? { ok: true, message: 'guardian 服务已重启（launchctl kickstart -k）。' }
      : {
          ok: false,
          message: `guardian 服务重启失败（code ${result.code}）。请手动执行：launchctl kickstart -k gui/${uid}/${label}`,
        };
  }
  if (platform === 'win32') {
    return {
      ok: true,
      message:
        'Windows 启动项将在下次登录时自动加载新版本；如需立即生效，请手动运行启动脚本或重启系统。',
    };
  }
  return {
    ok: true,
    message: '当前平台不支持自动重启守护服务，请按需手动重启。',
  };
}

export interface RestartProfileOptions {
  /** The CLI that starts the bot. */
  cliEntry: string;
  env?: NodeJS.ProcessEnv;
  spawn?: typeof spawnDetached;
  findProcess?: typeof findProfileProcess;
  restartManagedService?: typeof restartInstalledProfileService;
}

export interface RestartProfileResult {
  ok: boolean;
  message: string;
}

export async function restartProfileProcess(
  profile: string,
  options: RestartProfileOptions,
): Promise<RestartProfileResult> {
  const managed = await (
    options.restartManagedService ?? restartInstalledProfileService
  )(profile, {
    ...(options.env ? { env: options.env } : {}),
    respectIntent: false,
  });
  if (managed.installed) {
    return managed.restarted
      ? { ok: true, message: `已通过后台服务重启机器人 ${profile}。` }
      : { ok: false, message: `后台服务重启失败：${managed.detail}` };
  }
  const findProcess = options.findProcess ?? findProfileProcess;
  const proc = await findProcess(profile);
  if (!proc) {
    return {
      ok: false,
      message: `机器人 ${profile} 没有在运行，无需重启。`,
    };
  }
  try {
    process.kill(proc.pid, 'SIGTERM');
  } catch (error) {
    return {
      ok: false,
      message: `终止旧进程失败（pid ${proc.pid}）：${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
  // Give the old process a moment to release its resources (Feishu channel,
  // runtime subprocesses) before relaunching.
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  const spawn = options.spawn ?? spawnDetached;
  const spawned: DetachedSpawn = spawn(process.execPath, [options.cliEntry, 'start', '--profile', profile], options.env);
  return spawned.pid !== undefined
    ? {
        ok: true,
        message: `旧进程已终止（pid ${proc.pid}），已重新拉起机器人 ${profile}（pid ${spawned.pid}，后台运行）。`,
      }
    : {
        ok: false,
        message: `旧进程已终止（pid ${proc.pid}），但自动重启失败。请手动执行：npx lark-bot@latest start --profile ${profile}`,
      };
}
