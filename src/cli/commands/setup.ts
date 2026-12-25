import type { AgentDefinition } from '../../adapters/types.js';
import { loadRuntimeEnv } from '../../config/env.js';
import { resolveAppPaths } from '../../config/app-paths.js';
import { ConfigStore } from '../../config/profile-store.js';
import { ServiceManager } from '../../service/manager.js';
import type { ServiceStatus } from '../../service/types.js';
import { installApp, ownPackageSpec } from '../../upgrade/app-install.js';
import type { StartOptions } from '../../cli.js';
import { findAgents } from './doctor.js';
import { ensureBotProfile, mergeStartEnv } from './run.js';

export interface SetupDeps {
  env?: NodeJS.ProcessEnv;
  output?: (text: string) => void;
  install?: typeof installApp;
  ensureProfile?: typeof ensureBotProfile;
  agents?: readonly AgentDefinition[];
  service?: { install(): Promise<ServiceStatus> };
}

/** Everything a new bot needs: the package, a Feishu app, and a service that keeps it running. */
export async function runSetup(options: StartOptions = {}, deps: SetupDeps = {}): Promise<void> {
  const output = deps.output ?? ((text: string) => process.stdout.write(text));
  if (Boolean(options.appId) !== Boolean(options.appSecret)) {
    throw new Error('--app-id 与 --app-secret 必须同时提供；都不提供时扫码创建应用。');
  }
  const source = mergeStartEnv(options, deps.env);
  const env = loadRuntimeEnv(source);
  const paths = resolveAppPaths(env.home);
  const profileName = options.profile ?? 'default';

  const spec = ownPackageSpec(source);
  output(`正在安装 ${spec}……\n`);
  await (deps.install ?? installApp)(paths, spec, { env: source });

  const store = new ConfigStore(paths.configFile);
  await store.load();
  await (deps.ensureProfile ?? ensureBotProfile)(store, { env, profileName, allowOnboarding: true });

  const service = deps.service ?? new ServiceManager({ profile: profileName, env: source, paths });
  const status = await service.install();
  if (status.state !== 'running') {
    throw new Error(`后台服务没有启动（${status.detail}）。查看日志：npx lark-bot@latest service logs --profile ${profileName}`);
  }
  const agents = await findAgents(env, paths, deps.agents);
  const installed = agents.filter(({ ok }) => ok).map(({ name }) => name);
  output(`\n✅ 机器人已在后台运行，电脑重启后会自己启动。\n`);
  output(installed.length > 0
    ? `这台电脑上找到的 agent：${installed.join('、')}。\n`
    : `⚠️ 这台电脑上还没有 agent，先装一个：\n${agents.map(({ name, homepage }) => `  ${name}  ${homepage}\n`).join('')}`);
  output(`在飞书里给它发 /provider 添加模型服务商（已经在电脑上登录过就不用），然后直接说话；发「菜单」看全部功能。\n`);
}
