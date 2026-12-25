import { loadRuntimeEnv } from '../../config/env.js';
import { resolveAppPaths } from '../../config/app-paths.js';
import { BotFleetStore } from '../../bot/fleet-store.js';
import { PACKAGE_NAME } from '../../platform/own-package.js';
import { ServiceManager } from '../../service/manager.js';
import type { ServiceStatus } from '../../service/types.js';
import { installApp, installedVersion, packageSpec } from '../../upgrade/app-install.js';
import { latestPublishedVersion } from '../../upgrade/npm.js';
import { compareVersions } from '../../upgrade/versions.js';

export interface UpgradeOptions {
  /** Only say what would change. */
  check?: boolean;
}

export interface UpgradeDeps {
  env?: NodeJS.ProcessEnv;
  output?: (text: string) => void;
  latest?: () => Promise<string | undefined>;
  install?: typeof installApp;
  serviceFor?: (profile: string) => { restartIfWanted(): Promise<ServiceStatus | undefined> };
}

/** Install the latest version, then restart every bot that runs in the background. */
export async function runUpgrade(options: UpgradeOptions = {}, deps: UpgradeDeps = {}): Promise<void> {
  const output = deps.output ?? ((text: string) => process.stdout.write(text));
  const source = deps.env ?? process.env;
  const paths = resolveAppPaths(loadRuntimeEnv(source).home);
  const current = installedVersion(paths);
  if (current === undefined) throw new Error('还没有安装。请先运行 npx lark-bot@latest setup。');
  const latest = await (deps.latest ?? (() => latestPublishedVersion(PACKAGE_NAME)))();
  if (latest === undefined) throw new Error('查不到最新版本，请检查网络后重试。');
  if (compareVersions(latest, current) <= 0) {
    output(`✅ 已是最新版本 ${current}\n`);
    return;
  }
  if (options.check) {
    output(`⬆️ 有新版本 ${latest}（当前 ${current}）\n`);
    return;
  }
  output(`正在更新到 ${latest}……\n`);
  await (deps.install ?? installApp)(paths, packageSpec(latest), { env: source });
  const fleet = new BotFleetStore(paths.fleetFile);
  await fleet.load();
  const serviceFor = deps.serviceFor ?? ((profile: string) => new ServiceManager({ profile, env: source, paths }));
  for (const { name } of fleet.list()) {
    const status = await serviceFor(name).restartIfWanted();
    if (status) output(`${name}：${status.state === 'running' ? '已重启' : `没有启动（${status.detail}）`}\n`);
  }
  output(`✅ 已更新到 ${latest}\n`);
}
