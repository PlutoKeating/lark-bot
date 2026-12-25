import { spawn } from 'node:child_process';
import { loadRuntimeEnv } from '../../config/env.js';
import { resolveAppPaths } from '../../config/app-paths.js';
import {
  channelHealthLabel,
  heartbeatAgeMs,
  readHeartbeat,
  type HeartbeatPayload,
} from '../../guardian/heartbeat.js';
import { ServiceManager } from '../../service/manager.js';
import { ensureBotProfile } from './run.js';
import { ConfigStore } from '../../config/profile-store.js';
import type { ServiceStatus } from '../../service/types.js';

export type ServiceAction =
  | 'install'
  | 'start'
  | 'status'
  | 'logs'
  | 'restart'
  | 'stop'
  | 'uninstall';

export interface ServiceCommandOptions {
  profile?: string;
  lines?: number;
  follow?: boolean;
}

export interface ServiceCommandDeps {
  manager?: ServiceManager;
  output?: (text: string) => void;
  followLog?: (path: string, lines: number) => Promise<void>;
  ensureConfigured?: (options: ServiceCommandOptions) => Promise<void>;
  heartbeat?: () => Promise<HeartbeatPayload | undefined>;
}

function managerFor(options: ServiceCommandOptions): ServiceManager {
  const env = loadRuntimeEnv(process.env);
  return new ServiceManager({
    ...(options.profile ? { profile: options.profile } : {}),
    env: process.env,
    paths: resolveAppPaths(env.home),
  });
}

export function formatServiceStatus(status: ServiceStatus, heartbeat: HeartbeatPayload | undefined): string {
  return [
    'lark-bot 后台服务',
    `  name:      ${status.name}`,
    `  platform:  ${status.platform}`,
    `  installed: ${status.installed ? '是' : '否'}`,
    `  autostart: ${status.autostartEnabled ? '已启用' : '未启用'}`,
    `  state:     ${status.state}`,
    `  detail:    ${status.detail}`,
    `  pid:       ${status.pid ?? '-'}`,
    `  restarts:  ${status.restarts ?? '-'}`,
    `  heartbeat: ${heartbeat === undefined ? '暂无' : `${heartbeatAgeMs(heartbeat)}ms`}`,
    `  channel:   ${channelHealthLabel(heartbeat?.channel)}`,
  ].join('\n');
}

/** Credentials given in the environment go into the configuration, the only place the service reads them from. */
async function ensureConfigured({ profile = 'default' }: ServiceCommandOptions): Promise<void> {
  const env = loadRuntimeEnv(process.env);
  const store = new ConfigStore(resolveAppPaths(env.home).configFile);
  await store.load();
  await ensureBotProfile(store, { env, profileName: profile, allowOnboarding: false });
}

function readBotHeartbeat({ profile = 'default' }: ServiceCommandOptions): Promise<HeartbeatPayload | undefined> {
  const paths = resolveAppPaths(loadRuntimeEnv(process.env).home);
  return readHeartbeat(paths.profilePath(profile, 'guardian', 'heartbeat.json'));
}

export async function runServiceCommand(
  action: ServiceAction,
  options: ServiceCommandOptions = {},
  deps: ServiceCommandDeps = {},
): Promise<void> {
  const manager = deps.manager ?? managerFor(options);
  const output = deps.output ?? ((text: string) => process.stdout.write(text));
  try {
    if (action === 'logs') {
      const lines = Math.max(1, options.lines ?? 100);
      const logs = await manager.logs(lines);
      output(`日志：${logs.path}\n${logs.text || '（暂无日志）'}\n`);
      if (options.follow) {
        await (deps.followLog ?? followLogFile)(logs.path, lines);
      }
      return;
    }

    if (action === 'install') await (deps.ensureConfigured ?? ensureConfigured)(options);
    const status =
      action === 'install' ? await manager.install()
        : action === 'start' ? await manager.start()
          : action === 'restart' ? await manager.restart()
            : action === 'stop' ? await manager.stop()
              : action === 'uninstall' ? await manager.uninstall()
                : await manager.status();
    const heartbeat = await (deps.heartbeat ?? (() => readBotHeartbeat(options)))();
    output(`${formatServiceStatus(status, heartbeat)}\n`);
    if (
      (action === 'install' || action === 'start' || action === 'restart') &&
      status.state !== 'running'
    ) process.exitCode = 1;
    if (action === 'status' && (!status.installed || status.state === 'error')) {
      process.exitCode = 1;
    }
  } catch (error) {
    output(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

export function followLogFile(path: string, lines: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = process.platform === 'win32'
      ? spawn('powershell.exe', [
          '-NoProfile', '-Command',
          `Get-Content -Path '${path.replace(/'/g, "''")}' -Tail ${lines} -Wait`,
        ], { stdio: 'inherit' })
      : spawn('tail', ['-n', String(lines), '-F', path], { stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', () => resolve());
  });
}
