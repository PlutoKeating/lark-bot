import { loadRuntimeEnv } from '../../config/env.js';
import { resolveAppPaths } from '../../config/app-paths.js';
import { ConfigStore } from '../../config/profile-store.js';
import { BotFleetStore, validBotInstanceName } from '../../bot/fleet-store.js';
import { AgentChoices } from '../../agents/choices.js';
import { findAgents, pickAgent } from './doctor.js';
import { ensureBotProfile } from './run.js';
import { ServiceManager } from '../../service/manager.js';
import type { ServiceStatus } from '../../service/types.js';
import { installApp, installedVersion, ownPackageSpec } from '../../upgrade/app-install.js';

export type BotCommandAction = 'add' | 'list' | 'status' | 'remove';

export interface BotCommandOptions {
  name?: string;
  appId?: string;
  appSecret?: string;
  tenant?: string;
  workspace?: string;
  /** The agent the instance starts with; the first installed one without it. */
  agent?: string;
  /** `provider/model` of that agent the instance starts with. */
  model?: string;
}

interface ManagedService {
  install(): Promise<ServiceStatus>;
  status(): Promise<ServiceStatus>;
  uninstall(): Promise<ServiceStatus>;
}

export interface BotCommandDeps {
  env?: NodeJS.ProcessEnv;
  output?: (text: string) => void;
  install?: typeof installApp;
  ensureProfile?: typeof ensureBotProfile;
  serviceFor?: (name: string, env: NodeJS.ProcessEnv) => ManagedService;
  findAgents?: typeof findAgents;
  waitForIdentity?: typeof waitForBotIdentity;
  identityWaitMs?: number;
}

export async function runBotCommand(
  action: BotCommandAction,
  options: BotCommandOptions = {},
  deps: BotCommandDeps = {},
): Promise<void> {
  const output = deps.output ?? ((text: string) => process.stdout.write(text));
  const sourceEnv = mergeBotEnv(deps.env ?? process.env, options);
  const runtime = loadRuntimeEnv(sourceEnv);
  const paths = resolveAppPaths(runtime.home);
  const fleet = new BotFleetStore(paths.fleetFile);
  const configs = new ConfigStore(paths.configFile);
  await Promise.all([fleet.load(), configs.load()]);

  const serviceFor = deps.serviceFor ?? ((name: string, env: NodeJS.ProcessEnv) =>
    new ServiceManager({ profile: name, env, paths }));

  const choicesFor = async (name: string): Promise<AgentChoices> => {
    const choices = new AgentChoices(paths.profilePath(name, 'agents.json'));
    await choices.load();
    return choices;
  };
  /** The model of the agent that works where nothing else was chosen. */
  const modelOf = async (name: string): Promise<string> => {
    const choices = await choicesFor(name);
    const agent = choices.defaultAgent();
    return (agent && choices.models(agent).default()) ?? 'default';
  };

  if (action === 'list') {
    const rows = await Promise.all(fleet.list().map(async (entry) => {
      const status = await serviceFor(entry.name, sourceEnv).status();
      return [
        entry.name,
        entry.botName ?? entry.botOpenId ?? 'identity pending',
        status.state,
        await modelOf(entry.name),
      ].join('\t');
    }));
    output(rows.length > 0
      ? `name\tbot\tservice\tmodel\n${rows.join('\n')}\n`
      : '尚未添加多机器人实例。使用 `npx lark-bot@latest bot add <name>` 添加。\n');
    return;
  }

  const name = requiredName(options.name);
  if (action === 'remove' && name === 'default') {
    throw new Error('默认主机器人不能通过 `bot remove` 删除；请使用 service uninstall。');
  }
  const current = fleet.get(name);
  if (action === 'status') {
    if (!current) throw new Error(`机器人实例不存在：${name}`);
    const status = await serviceFor(current.name, sourceEnv).status();
    output(formatBotStatus(current, status, await modelOf(current.name)));
    return;
  }

  if (action === 'remove') {
    if (!current) throw new Error(`机器人实例不存在：${name}`);
    await serviceFor(current.name, sourceEnv).uninstall();
    await configs.removeProfile(name);
    await fleet.remove(name);
    output(
      `✅ 已移除机器人实例 ${name}；服务和凭据已删除，${paths.profileDir(name)} 中的会话/工作树数据保留。\n`,
    );
    return;
  }

  if (current) throw new Error(`机器人实例已存在：${name}`);
  if (configs.getProfile(name)) {
    throw new Error(`已经有同名配置：${name}；请使用其他实例名。`);
  }
  if (Boolean(options.appId) !== Boolean(options.appSecret)) {
    throw new Error('--app-id 与 --app-secret 必须同时提供；都不提供时使用二维码绑定。');
  }
  // A model belongs to an agent: it is meant for the one this instance is going to work with.
  const agent = options.model || options.agent
    ? pickAgent(await (deps.findAgents ?? findAgents)(runtime, paths), options.agent)
    : undefined;
  if (options.model && !agent) throw new Error('--model 需要先装好一个 agent。');
  if (installedVersion(paths) === undefined) {
    await (deps.install ?? installApp)(paths, ownPackageSpec(sourceEnv), { env: sourceEnv });
  }
  await (deps.ensureProfile ?? ensureBotProfile)(configs, { env: runtime, profileName: name, allowOnboarding: true });
  if (agent) {
    const choices = await choicesFor(name);
    await choices.setDefaultAgent(agent.id);
    if (options.model) await choices.models(agent.id).setDefault(options.model);
  }
  await fleet.add(name);
  const service = serviceFor(name, sourceEnv);
  try {
    const status = await service.install();
    if (status.state !== 'running') throw new Error(`服务未进入 running（当前 ${status.state}）`);
    const waitForIdentity = deps.waitForIdentity ?? waitForBotIdentity;
    await waitForIdentity(fleet, name, deps.identityWaitMs ?? 120_000);
  } catch (error) {
    try {
      await service.uninstall();
      await fleet.remove(name);
      await configs.removeProfile(name);
    } catch (cleanupError) {
      throw new Error(
        `机器人实例 ${name} 启动失败，且自动回滚未完成（可重试 bot remove）：` +
        `${errorMessage(error)}；清理错误：${errorMessage(cleanupError)}`,
      );
    }
    throw new Error(`机器人实例 ${name} 启动失败，已回滚凭据与 fleet 注册：${errorMessage(error)}`);
  }
  output(`✅ 机器人实例 ${name} 已添加并启动${agent ? `，由 ${agent.name} 干活；在飞书里发 /agent 可以换` : ''}。\n`);
}

function requiredName(value: string | undefined): string {
  if (!value) throw new Error('请提供机器人实例名。');
  if (!validBotInstanceName(value)) {
    throw new Error('机器人实例名必须以小写字母开头，只能包含小写字母、数字和连字符，最长 32 字符。');
  }
  return value;
}

function mergeBotEnv(base: NodeJS.ProcessEnv, options: BotCommandOptions): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = {
    ...base,
    ...(options.tenant ? { LARK_BOT_TENANT: options.tenant } : {}),
    ...(options.workspace ? { LARK_BOT_WORKSPACE: options.workspace } : {}),
  };
  // Adding without explicit app flags must onboard a new PersonalAgent rather
  // than silently cloning credentials exported for the primary bot.
  delete merged.LARK_BOT_APP_ID;
  delete merged.LARK_BOT_APP_SECRET;
  if (options.appId) merged.LARK_BOT_APP_ID = options.appId;
  if (options.appSecret) merged.LARK_BOT_APP_SECRET = options.appSecret;
  return merged;
}

function formatBotStatus(
  entry: ReturnType<BotFleetStore['get']> & {},
  status: ServiceStatus,
  model: string,
): string {
  return [
    `机器人实例 ${entry.name}`,
    `  bot:     ${entry.botName ?? entry.botOpenId ?? 'identity pending'}`,
    `  service: ${status.state}`,
    `  model:   ${model}`,
    '',
  ].join('\n');
}

export async function waitForBotIdentity(
  fleet: BotFleetStore,
  name: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await fleet.load();
    const entry = fleet.get(name);
    if (entry?.startupError) throw new Error(entry.startupError);
    if (entry?.botOpenId) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('服务已启动，但未在时限内完成 bot open_id 登记');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
