import type { AgentDefinition } from '../../adapters/types.js';
import { loadRuntimeEnv } from '../../config/env.js';
import { resolveAppPaths } from '../../config/app-paths.js';
import { ConfigStore } from '../../config/profile-store.js';
import { installGuardian } from '../../guardian/install.js';
import type { RegistrationDeps } from '../../onboard/registration.js';
import { ServiceManager } from '../../service/manager.js';
import type { ServiceStatus } from '../../service/types.js';
import { installApp, ownPackageSpec } from '../../upgrade/app-install.js';
import type { StartOptions } from '../../cli.js';
import { AgentChoices } from '../../agents/choices.js';
import { findAgents, pickAgent } from './doctor.js';
import { ensureBotProfile, mergeStartEnv } from './run.js';

export interface SetupOptions extends StartOptions {
  /** The agent that works wherever nobody chose another one; the first installed one without it. */
  agent?: string;
  /**
   * Install the safety-net guardian as a system service. Defaults to true:
   * the guardian is a core, always-installed feature; pass `false` to opt out.
   */
  guardian?: boolean;
}

export interface SetupDeps {
  env?: NodeJS.ProcessEnv;
  output?: (text: string) => void;
  install?: typeof installApp;
  ensureProfile?: typeof ensureBotProfile;
  agents?: readonly AgentDefinition[];
  service?: { install(): Promise<ServiceStatus> };
  installGuardian?: typeof installGuardian;
  /** How the code to scan is shown; in the terminal without it. */
  onboarding?: RegistrationDeps;
  onStep?: (step: 'install' | 'scan' | 'start') => void;
}

/** Everything a new bot needs: the package, a Feishu app, a service that keeps it running, and its safety net. */
export async function runSetup(options: SetupOptions = {}, deps: SetupDeps = {}): Promise<void> {
  const output = deps.output ?? ((text: string) => process.stdout.write(text));
  if (Boolean(options.appId) !== Boolean(options.appSecret)) {
    throw new Error('--app-id 与 --app-secret 必须同时提供；都不提供时扫码创建应用。');
  }
  const source = mergeStartEnv(options, deps.env);
  const env = loadRuntimeEnv(source);
  const paths = resolveAppPaths(env.home);
  const profileName = options.profile ?? 'default';

  const agents = await findAgents(env, paths, deps.agents);
  const picked = pickAgent(agents, options.agent);

  const spec = ownPackageSpec(source);
  deps.onStep?.('install');
  output(`正在安装 ${spec}……\n`);
  await (deps.install ?? installApp)(paths, spec, { env: source });

  deps.onStep?.('scan');
  const store = new ConfigStore(paths.configFile);
  await store.load();
  await (deps.ensureProfile ?? ensureBotProfile)(store, { env, profileName, allowOnboarding: true, ...(deps.onboarding && { onboarding: deps.onboarding }) });

  const choices = new AgentChoices(paths.profilePath(profileName, 'agents.json'));
  await choices.load();
  if (picked && (options.agent || choices.defaultAgent() === undefined)) await choices.setDefaultAgent(picked.id);

  deps.onStep?.('start');
  const service = deps.service ?? new ServiceManager({ profile: profileName, env: source, paths });
  const status = await service.install();
  if (status.state !== 'running') {
    throw new Error(`后台服务没有启动（${status.detail}）。查看日志：npx hailit@latest service logs --profile ${profileName}`);
  }
  const withGuardian = options.guardian !== false;
  if (withGuardian) {
    const guardian = await (deps.installGuardian ?? installGuardian)({ env, profile: profileName });
    output(`${guardian.messages.join('\n')}\n`);
    if (!guardian.ok) {
      output('\n注意：guardian 服务未完全启用，请按上方提示手动执行；也可稍后重跑 `npx hailit@latest guardian install`。\n');
    }
  }
  const installed = agents.filter(({ ok }) => ok);
  output(`\n✅ 机器人已在后台运行，电脑重启后会自己启动。\n`);
  output(withGuardian
    ? '安全网守护已默认安装：机器人下线后仍可在飞书发送 /safemode 进入仅核心安全模式自救。\n查看状态：npx hailit@latest guardian status\n'
    : '本次未安装安全网守护（--no-guardian）。需要时随时执行 npx hailit@latest guardian install。\n');
  output(installed.length > 0
    ? `这台电脑上找到的 agent：${installed.map(({ name }) => name).join('、')}。` +
      (installed.length > 1
        ? `默认由 ${agents.find(({ id }) => id === choices.defaultAgent())?.name} 干活，在飞书里发 /agent 可以换。\n`
        : '\n')
    : `⚠️ 这台电脑上还没有 agent，先装一个：\n${agents.map(({ name, homepage }) => `  ${name}  ${homepage}\n`).join('')}`);
  output(`在飞书里直接给它发消息就能用，它用的是电脑上 agent 现有的登录和模型；发「菜单」看全部功能。\n`);
}
