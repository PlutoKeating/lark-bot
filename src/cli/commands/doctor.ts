import { stat } from 'node:fs/promises';
import { AGENTS } from '../../adapters/index.js';
import { errorMessage } from '../../adapters/kit/errors.js';
import type { AgentAvailability, AgentDefinition } from '../../adapters/types.js';
import { WorkspaceStore } from '../../workspace/store.js';
import { AppPermissions } from '../../onboard/permissions.js';
import { openLarkChannel } from '../../bridge/sdk-channel.js';
import { resolveAppPaths, type AppPaths } from '../../config/app-paths.js';
import { loadRuntimeEnv, type RuntimeEnv } from '../../config/env.js';
import { ConfigStore } from '../../config/profile-store.js';
import { PACKAGE_NAME } from '../../platform/own-package.js';
import { compareVersions, fetchNpmLatestVersionOnce } from '../../upgrade/versions.js';
import type { StartOptions } from '../../cli.js';
import { homedir } from 'node:os';
import {
  channelHealthLabel,
  heartbeatAgeMs,
  isHeartbeatFresh,
  readHeartbeat,
} from '../../guardian/heartbeat.js';
import { readGuardianUnit } from '../../guardian/install.js';
import { loadUpgradeState, upgradeStatePath } from '../../upgrade/state.js';
import { ServiceManager } from '../../service/manager.js';
import { mergeStartEnv } from './run.js';

export interface DoctorOptions extends StartOptions {
  version?: string;
  output?: (text: string) => void;
  /** Injectable npm-latest probe (tests); defaults to a short best-effort fetch. */
  probeLatestFn?: (packageName: string) => Promise<string | undefined>;
  /** Root for the guardian service entry (tests; defaults to homedir). */
  guardianRoot?: string;
  /** Injectable background service (tests). */
  service?: Pick<ServiceManager, 'readMetadata' | 'status'>;
  /** Injectable agents (tests). */
  agents?: readonly AgentDefinition[];
  /** Injectable Feishu group-history probe (tests). */
  missingPermissionsFn?: (app: { appId: string; appSecret: string; tenant: 'feishu' | 'lark' }) => Promise<string[]>;
}

export interface DoctorResult {
  lines: string[];
  critical: boolean;
}

/** The report lines, and whether any critical check failed. */
export async function runDoctorChecks(
  options: DoctorOptions,
): Promise<DoctorResult> {
  const env = loadRuntimeEnv(mergeStartEnv(options));
  const paths = resolveAppPaths(env.home);
  const profileName = options.profile ?? 'default';
  const store = new ConfigStore(paths.configFile);
  await store.load();
  const profile = store.getProfile(profileName);

  const lines: string[] = [
    'lark-bot doctor',
    `version: ${options.version ?? 'unknown'}`,
    `node: ${process.version}`,
    `profile: ${profileName}`,
    `home: ${paths.root}`,
  ];

  // Best effort: a registry hiccup must never fail doctor.
  const upgradeCheckEnabled = (process.env.LARK_BOT_UPGRADE_CHECK ?? '1') !== '0';
  if (upgradeCheckEnabled && options.version) {
    try {
      const probe = options.probeLatestFn ?? fetchNpmLatestVersionOnce;
      const latest = await probe(PACKAGE_NAME);
      if (latest !== undefined) {
        lines.push(
          compareVersions(latest, options.version) > 0
            ? `upgrade: 有新版本 ${latest}（当前 ${options.version}）；执行 npx lark-bot@latest upgrade --restart 更新`
            : `upgrade: 已是最新（${latest}）`,
        );
      }
    } catch {
      // Best effort — the reminder must never fail doctor.
    }
  }
  const unit = await readGuardianUnit(process.platform, options.guardianRoot ?? homedir());
  lines.push(
    unit === undefined
      ? 'guardian: ⚠️ 没有安装，机器人掉线后无法在飞书里自救；执行 npx lark-bot@latest guardian install 安装'
      : /_npx[\\/]/.test(unit)
        ? 'guardian: ⚠️ 服务单元指向 npx 缓存路径（npm 清缓存后可能失效）；请重新执行 npx lark-bot@latest guardian install'
        : 'guardian: ok (服务单元路径稳定)',
  );
  try {
    const service = options.service ?? new ServiceManager({ profile: profileName, paths });
    if (await service.readMetadata()) {
      const status = await service.status();
      lines.push(
        `service: ${status.state} (${status.platform}; autostart=${status.autostartEnabled ? 'on' : 'off'}${status.pid ? `; pid=${status.pid}` : ''})`,
      );
      if (!status.installed) {
        lines.push(`service: ⚠️ 系统里的服务入口不见了；请运行 npx lark-bot@latest service install --profile ${profileName}`);
      }
    } else {
      lines.push('service: not installed');
    }
  } catch (error) {
    lines.push(`service: ⚠️ 状态检查失败（${error instanceof Error ? error.message : String(error)}）`);
  }
  // The heartbeat also carries the state of the WebSocket, so doctor can tell
  // "engine alive" apart from "Feishu channel ready".
  const heartbeat = await readHeartbeat(paths.profilePath(profileName, 'guardian', 'heartbeat.json'));
  const running = isHeartbeatFresh(heartbeat, env.guardianStaleMs);
  if (heartbeat && !running) {
    lines.push(`channel: ⚠️ 机器人没有在运行（最后一次心跳在 ${String(Math.round(heartbeatAgeMs(heartbeat) / 60_000))} 分钟前）`);
  } else {
    lines.push(`channel: ${channelHealthLabel(heartbeat?.channel)}`);
  }
  if (running && heartbeat?.channel && !heartbeat.channel.ready) {
    lines.push('channel: ⚠️ 机器人进程存活但通道未就绪（半开/重连/失败）；请检查网络，或执行 npx lark-bot@latest service restart');
  }
  const last = (await loadUpgradeState(upgradeStatePath(paths.root)))?.lastUpgrade;
  if (last?.pendingRestart && !(heartbeat && Date.parse(heartbeat.startedAt) > Date.parse(last.at))) {
    lines.push('upgrade: 上次升级未自动重启（如尚未重启，请执行 npx lark-bot@latest service restart 以加载新版本）。');
  }
  let critical = false;

  if (!profile) {
    lines.push('config: missing');
    critical = true;
  } else {
    lines.push(
      [
        'config: ok',
        `tenant=${profile.tenant}`,
        `app_id=${profile.accounts.appId}`,
        `app_secret=${profile.accounts.appSecret ? 'present' : 'missing'}`,
        `allowed_users=${profile.access.allowedUsers.length}`,
        `allowed_chats=${profile.access.allowedChats.length}`,
      ].join(' '),
    );
    if (!profile.accounts.appId || !profile.accounts.appSecret) critical = true;
  }

  if (profile) {
    const workspaces = new WorkspaceStore(paths.workspacesFile(profileName));
    await workspaces.load();
    if (env.groupNoAt || workspaces.hasProjects()) {
      const { appId, appSecret } = profile.accounts;
      const probe = options.missingPermissionsFn ?? missingPermissions;
      lines.push(await probe({ appId, appSecret, tenant: profile.tenant }).then(
        (missing) => missing.length === 0
          ? 'app_permissions: ok'
          : `app_permissions: missing ${missing.join(', ')} (在项目群里 @ 机器人发 /open 加项目名，点卡片上的按钮补上)`,
        (error: unknown) => `app_permissions: unknown (${error instanceof Error ? error.message : String(error)})`,
      ));
    }
  }

  const workspace =
    options.workspace ??
    profile?.workspaces.default ??
    env.workspace ??
    paths.profilePath(profileName, 'workspace');
  try {
    const info = await stat(workspace);
    lines.push(`workspace: ${workspace} (${info.isDirectory() ? 'directory' : 'not-directory'})`);
  } catch {
    lines.push(`workspace: ${workspace} (missing)`);
  }

  const agents = await findAgents(env, paths, options.agents);
  for (const { id, name, homepage, ok, version, error } of agents) {
    if (!ok) {
      lines.push(`agent ${id}: ${error ?? 'unavailable'} — ${name}: ${homepage}`);
      continue;
    }
    lines.push(`agent ${id}: ok (${name} ${version ?? ''})`);
    const definition = (options.agents ?? AGENTS).find((agent) => agent.id === id)!;
    const report = definition.diagnose?.({ command: env.agentCommands[id], stateDir: paths.agentDir(id) });
    lines.push(...await (report ?? Promise.resolve([])).catch((problem: unknown) => [`plugin: ⚠️ ${errorMessage(problem)}`]));
  }
  if (!agents.some(({ ok }) => ok)) {
    lines.push('agent: ⚠️ 一个可用的都没有，至少装一个');
    critical = true;
  }

  return { lines, critical };
}

export type FoundAgent = AgentAvailability & Pick<AgentDefinition, 'id' | 'name' | 'homepage'>;

/** The agent somebody named, or else the first one that is installed. */
export function pickAgent(found: readonly FoundAgent[], id: string | undefined): FoundAgent | undefined {
  if (id === undefined) return found.find(({ ok }) => ok);
  const named = found.find((agent) => agent.id === id);
  if (!named) throw new Error(`没有叫 ${id} 的 agent；可选：${found.map((agent) => agent.id).join('、')}。`);
  if (!named.ok) throw new Error(`这台电脑上没有装好 ${named.name}：${named.homepage}`);
  return named;
}

/** Every agent the bot can work with, and whether it is on this computer. */
export async function findAgents(
  env: RuntimeEnv,
  paths: AppPaths,
  definitions: readonly AgentDefinition[] = AGENTS,
): Promise<FoundAgent[]> {
  return Promise.all(definitions.map(async ({ id, name, homepage, create }) => {
    const adapter = create({ command: env.agentCommands[id], stateDir: paths.agentDir(id) });
    const availability = await adapter.checkAvailability();
    await adapter.dispose();
    return { id, name, homepage, ...availability };
  }));
}

async function missingPermissions(app: { appId: string; appSecret: string; tenant: 'feishu' | 'lark' }): Promise<string[]> {
  const channel = openLarkChannel({
    appId: app.appId,
    appSecret: app.appSecret,
    domain: app.tenant === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn',
    source: 'lark-bot-doctor',
  });
  return new AppPermissions(app.appId, channel).missing();
}

export async function runDoctor(options: DoctorOptions): Promise<void> {
  const { lines, critical } = await runDoctorChecks(options);
  const output = options.output ?? ((text: string) => process.stdout.write(text));
  output(`${lines.join('\n')}\n`);
  if (critical) process.exitCode = 1;
}
