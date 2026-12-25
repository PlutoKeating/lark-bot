import { stat } from 'node:fs/promises';
import { buildAgentAdapter } from '../../adapters/index.js';
import { WorkspaceStore } from '../../workspace/store.js';
import { AppPermissions } from '../../onboard/permissions.js';
import { openLarkChannel } from '../../bridge/sdk-channel.js';
import { resolveAppPaths } from '../../config/app-paths.js';
import { loadRuntimeEnv } from '../../config/env.js';
import { ConfigStore } from '../../config/profile-store.js';
import { PACKAGE_NAME } from '../../platform/own-package.js';
import { compareVersions, fetchNpmLatestVersionOnce } from '../../upgrade/versions.js';
import type { StartOptions } from '../../cli.js';
import { ServiceManager } from '../../service/manager.js';
import { mergeStartEnv } from './run.js';

export interface DoctorOptions extends StartOptions {
  version?: string;
  output?: (text: string) => void;
  /** Injectable npm-latest probe (tests); defaults to a short best-effort fetch. */
  probeLatestFn?: (packageName: string) => Promise<string | undefined>;
  /** Injectable background service (tests). */
  service?: Pick<ServiceManager, 'readMetadata' | 'status'>;
  /** Injectable adapter builder (tests). */
  buildAdapterFn?: typeof buildAgentAdapter;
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
    `agent: ${env.agent}`,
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
            ? `upgrade: 有新版本 ${latest}（当前 ${options.version}）；执行 npx lark-bot@latest upgrade 更新`
            : `upgrade: 已是最新（${latest}）`,
        );
      }
    } catch {
      // Best effort — the reminder must never fail doctor.
    }
  }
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

  try {
    const adapter = (options.buildAdapterFn ?? buildAgentAdapter)(env);
    const availability = await adapter.checkAvailability();
    if (availability.ok) {
      lines.push(`${adapter.displayName}: ok${availability.version ? ` (${availability.version})` : ''}`);
    } else {
      lines.push(`${adapter.displayName}: unavailable (${availability.error ?? 'unknown'})`);
      critical = true;
    }
    await adapter.dispose?.();
  } catch (error) {
    lines.push(`agent: unavailable (${error instanceof Error ? error.message : String(error)})`);
    critical = true;
  }

  return { lines, critical };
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
