import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { AgentDefinition, AgentModelRoute } from '../../adapters/types.js';
import type { LarkChannel } from '@larksuite/channel';
import type { RuntimeEnv } from '../../config/env.js';
import { AGENTS } from '../../adapters/index.js';
import { AgentChoices } from '../../agents/choices.js';
import { AgentHub, type Agent } from '../../agents/hub.js';
import { ActiveRuns, type ActiveRunHandle } from '../../bot/active-runs.js';
import { RunningTasks, taskOf } from '../../bot/running-tasks.js';
import { ApprovalRegistry } from '../../bot/approvals.js';
import { ConcurrencyStore } from '../../bot/concurrency-store.js';
import { chatLink } from '../../workspace/project-groups.js';
import { JellitLink } from '../../jellit/link.js';
import { handedTaskText, renderHandedTaskCard } from '../../card/jellit-card.js';
import { settleCard } from '../../card/settled-card.js';
import { toolGlance } from '../../card/tool-text.js';
import { DensityStore } from '../../bot/density-store.js';
import { ScopeSettings } from '../../bot/scope-settings.js';
import { PermissionNotice } from '../../bot/permission-notice.js';
import { GroupConsent } from '../../bot/group-consent.js';
import { StepNudgeStore } from '../../bot/step-nudge-store.js';
import { StepNudges } from '../../notify/step-nudges.js';
import { PendingQueue } from '../../bot/pending-queue.js';
import { QuestionRegistry } from '../../bot/questions.js';
import { RetentionStore } from '../../bot/retention-store.js';
import { RoleStore } from '../../bot/role-store.js';
import { RunPolicyStore } from '../../bot/run-policy.js';
import { IsolationStore } from '../../bot/isolation-store.js';
import { PermissionControl } from '../../bot/permission-control.js';
import { PermissionPolicyStore } from '../../bot/permission-policy-store.js';
import {
  NotificationPreferenceStore,
  type NotificationPreference,
} from '../../bot/notification-preference-store.js';
import { ReplyPolicyStore } from '../../bot/reply-policy-store.js';
import { defaultLanguagePolicy, LanguagePolicyStore } from '../../bot/language-policy-store.js';
import { durableMessageFor, startChannel, type BridgeChannel, type QueuedMessage } from '../../bridge/channel.js';
import { adaptLarkChannel } from '../../bridge/lark-channel.js';
import { presentFollowUp, runAgentBatch, runNativeCommand, type RunFlowInput } from '../../bridge/run-flow.js';
import { ChatBubbles } from '../../bridge/chat-bubbles.js';
import { MessageReactions } from '../../bridge/message-reactions.js';
import { Steering } from '../../bridge/steering.js';
import { ScopeDirectory } from '../../bridge/scope-directory.js';
import { memberOwnerForScope } from '../../bridge/scope-isolation.js';
import type { StreamingChannel } from '../../bridge/types.js';
import { AGENT_GUIDANCE } from '../../notify/agent-guidance.js';
import { ToolServer } from '../../notify/tool-server.js';
import { bridgeTools, destinationOf, type ToolHandlers } from '../../notify/tools.js';
import { buildAskHandler } from '../../notify/ask-handler.js';
import { buildFileHandler } from '../../notify/file-handler.js';
import { NotificationDispatcher } from '../../notify/notification-dispatcher.js';
import { NotificationChannelStore, OutboundSinkRegistry } from '../../notify/sinks/index.js';
import { prepareTurn, turnBatch } from '../../bridge/turn-batch.js';
import { ReplyDispatcher } from '../../bridge/reply-dispatcher.js';
import type { StartOptions } from '../../cli.js';
import { resolveAppPaths } from '../../config/app-paths.js';
import { AccessManager } from '../../config/access-manager.js';
import { loadRuntimeEnv } from '../../config/env.js';
import { ConfigStore } from '../../config/profile-store.js';
import { routeText } from '../../agents/models.js';
import { log } from '../../core/logger.js';
import { onboardPersonalAgent, type RegistrationDeps } from '../../onboard/registration.js';
import { prepareAttachments } from '../../media/attachments.js';
import { SessionStore } from '../../session/store.js';
import { archiveScopeSlug, SessionArchive } from '../../session/archive.js';
import { WorkspaceStore } from '../../workspace/store.js';
import { currentVersion } from '../../upgrade/update-check.js';
import { redactSecrets } from '../../config/security.js';
import { bilingualMarkdown } from '../../card/i18n.js';
import { UpdateNotifier } from '../../upgrade/update-notifier.js';
import { BotFleetStore } from '../../bot/fleet-store.js';
import { BotHandoffGuard } from '../../bot/handoff-guard.js';
import { homedir } from 'node:os';
import { JobLedger } from '../../bot/job-ledger.js';
import {
  claimJobDispatch,
  prepareDurableJobRecovery,
  persistJobTerminalAndNotify,
  recoverDurableJobs,
} from '../../bridge/job-recovery.js';
import {
  createDiagnosticBundle,
  knownSecretsFromEnv,
} from '../../diagnostics/bundle.js';
import { SecretRequestRegistry } from '../../secret/registry.js';
import { appOwner } from '../../onboard/app-owner.js';
import { startHeartbeat } from '../../guardian/heartbeat.js';
import { GuardianUpdateHandoff } from '../../guardian/update-handoff.js';
import { ServiceManager } from '../../service/manager.js';
import { buildStartTaskHandler } from '../../notify/start-task-handler.js';
import { buildConfigureHandler } from '../../notify/configure-handler.js';
import { ChannelRestart, restartServiceDetached } from '../../service/channel-restart.js';
import { appCli, updateFailureHint } from '../../upgrade/app-install.js';
import { ChannelUpdate } from '../../upgrade/channel-update.js';
import { readServiceEnv } from '../../service/env-snapshot.js';

const DEBOUNCE_MS = 600;

export interface BridgeEngineStatus {
  state: 'running' | 'stopped';
  profile: string;
  home: string;
  defaultAgent: string;
  startedAt: string | undefined;
  workspace: string | undefined;
}

export interface BridgeEngine {
  readonly profile: string;
  readonly home: string;
  status(): BridgeEngineStatus;
  stop(): Promise<void>;
}

export interface BridgeEngineOptions {
  env: RuntimeEnv;
  profileName: string;
  /** Allow first-run QR onboarding when no credentials exist. */
  allowOnboarding: boolean;
  /** Injectable channel factory (tests / host integration). */
  createChannel?: Parameters<typeof startChannel>[0]['createChannel'];
  /** Injectable agents (tests); otherwise every known one. */
  agents?: readonly AgentDefinition[];
}

export interface EnsureProfileOptions {
  env: RuntimeEnv;
  profileName: string;
  allowOnboarding: boolean;
  /** How the code to scan is shown; in the terminal without it. */
  onboarding?: RegistrationDeps;
}

export async function ensureBotProfile(
  store: ConfigStore,
  options: EnsureProfileOptions,
): Promise<boolean> {
  const { env, profileName } = options;
  if (env.appId && env.appSecret) {
    const profileInput: Parameters<ConfigStore['saveProfile']>[1] = {
      tenant: env.tenant,
      appId: env.appId,
      appSecret: env.appSecret,
      stopGraceMs: env.stopGraceMs,
      runTimeoutMs: env.runTimeoutMs,
    };
    if (env.workspace !== undefined) profileInput.workspace = env.workspace;
    await store.saveProfile(profileName, profileInput);
  }

  if (store.getProfile(profileName)) return true;

  if (!options.allowOnboarding) {
    throw new Error('还没有飞书 / Lark 应用。请先运行 npx hailit@latest setup。');
  }

  try {
    const created = await onboardPersonalAgent(options.onboarding);
    const onboardingProfile: Parameters<ConfigStore['saveProfile']>[1] = {
      tenant: created.tenant,
      appId: created.appId,
      appSecret: created.appSecret,
      stopGraceMs: env.stopGraceMs,
      runTimeoutMs: env.runTimeoutMs,
    };
    if (created.operatorOpenId !== undefined) {
      onboardingProfile.operatorOpenId = created.operatorOpenId;
    }
    if (env.workspace !== undefined) onboardingProfile.workspace = env.workspace;
    await store.saveProfile(profileName, onboardingProfile);
    return true;
  } catch (error) {
    log.fail('onboarding', error);
    throw new Error(`扫码创建应用失败：${errorMessage(error)}`);
  }
}

export function mergeStartEnv(options: StartOptions, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...base,
    ...(options.workspace ? { LARK_BOT_WORKSPACE: options.workspace } : {}),
    ...(options.tenant ? { LARK_BOT_TENANT: options.tenant } : {}),
    ...(options.appId ? { LARK_BOT_APP_ID: options.appId } : {}),
    ...(options.appSecret ? { LARK_BOT_APP_SECRET: options.appSecret } : {}),
  };
}

/**
 * Start the bridge engine. Runs the full Feishu channel pipeline (stores,
 * adapter, card queue, tool server) and returns a handle that can be
 * stopped. No process-level signal handling: the CLI wrapper owns signals.
 */
export async function startBridgeEngine(
  options: BridgeEngineOptions,
): Promise<BridgeEngine> {
  const env = options.env;
  const paths = resolveAppPaths(env.home);
  const profileName = options.profileName;
  const configStore = new ConfigStore(paths.configFile);
  const fleet = new BotFleetStore(paths.fleetFile);
  const handoffGuard = new BotHandoffGuard(paths.handoffFile);
  await Promise.all([configStore.load(), fleet.load()]);
  await fleet.ensure(profileName);

  const ready = await ensureBotProfile(configStore, {
    env,
    profileName,
    allowOnboarding: options.allowOnboarding,
  });
  if (!ready) {
    throw new Error('bot profile 未就绪。');
  }
  const activeProfile = configStore.getProfile(profileName);
  if (!activeProfile) {
    throw new Error('本地配置读取失败，请检查后重试。');
  }

  const defaultWorkspace =
    activeProfile.workspaces.default ?? env.workspace ?? paths.profilePath(profileName, 'workspace');
  await mkdir(defaultWorkspace, { recursive: true });

  const permissionNotice = new PermissionNotice(
    paths.profilePath(profileName, 'permission-notice.json'), paths.profilePath(profileName, 'scopes.json'),
  );
  const agentChoices = new AgentChoices(paths.profilePath(profileName, 'agents.json'));
  await agentChoices.load();
  const agents = new AgentHub(options.agents ?? AGENTS, agentChoices, (id) => ({
    ...(env.agentCommands[id] === undefined ? {} : { command: env.agentCommands[id] }),
    stateDir: paths.agentDir(id),
    stopGraceMs: activeProfile.preferences.stopGraceMs ?? env.stopGraceMs,
    // Asked for when the agent starts, which is after the tool server did.
    mcp: () => ({ url: toolServer.url!, token: toolServer.token }),
  }));
  const sessions = new SessionStore(paths.sessionsFile(profileName));
  const jobs = new JobLedger(paths.jobsFile(profileName));
  const archiver = new SessionArchive(paths.archivesDir(profileName));
  const workspaces = new WorkspaceStore(paths.workspacesFile(profileName));
  const roleStore = new RoleStore(paths.profilePath(profileName, 'roles.json'));
  const scopeDirectory = new ScopeDirectory(paths.profilePath(profileName, 'scopes.json'));
  const isolationStore = new IsolationStore(paths.profilePath(profileName, 'isolation.json'));
  const permissionPolicies = new PermissionPolicyStore(
    paths.permissionPoliciesFile(profileName),
    env.permissionDefault,
  );
  const notificationPreferences = new NotificationPreferenceStore(paths.notificationPreferencesFile(profileName));
  const scopeSettings = new ScopeSettings(paths.profilePath(profileName, 'scope-settings.json'));
  const stepNudgeStore = new StepNudgeStore(paths.stepNudgesFile(profileName));
  const groupConsent = new GroupConsent(paths.profilePath(profileName, 'groups.json'));
  const notificationChannels = new NotificationChannelStore(paths.notificationChannelsFile(profileName));
  const notificationSinks = new OutboundSinkRegistry(notificationChannels);
  const replyPolicies = new ReplyPolicyStore(paths.replyPoliciesFile(profileName));
  const languagePolicies = new LanguagePolicyStore(
    paths.languagePoliciesFile(profileName),
    defaultLanguagePolicy(activeProfile.tenant),
  );
  // Read once: an update replaces the files on disk while this process still runs the old ones.
  const runningVersion = currentVersion();
  const restartService = () =>
    restartServiceDetached(appCli(paths), profileName, paths.profilePath(profileName, 'restart.log'));
  const isService = async () => await new ServiceManager({ profile: profileName, paths }).readMetadata() !== undefined;
  const updateHandoff = new GuardianUpdateHandoff({
    file: paths.profilePath(profileName, 'update.json'),
    profile: profileName,
  });
  const channelUpdates = new ChannelUpdate({ current: runningVersion, handoff: updateHandoff, installed: isService });
  const restarts = new ChannelRestart({
    profile: profileName,
    file: paths.profilePath(profileName, 'restart.json'),
    installed: isService,
    restart: restartService,
    onFailed: async (route, reason) => {
      log.warn('restart', 'failed', { reason });
      await liveChannel().sendMarkdown(
        route.chatId,
        bilingualMarkdown(`⚠️ 没能重启：${redactSecrets(reason)}`, `⚠️ Could not restart: ${redactSecrets(reason)}`),
        { replyTo: route.messageId, ...(route.threadId ? { threadId: route.threadId } : {}) },
      );
    },
  });
  await Promise.all([
    sessions.load(),
    jobs.load(),
    workspaces.load(),
    roleStore.load(),
    scopeDirectory.load(),
    isolationStore.load(),
    permissionPolicies.load(),
    notificationPreferences.load(),
    stepNudgeStore.load(),
    groupConsent.load(),
    scopeSettings.load(),
    notificationChannels.load(),
    replyPolicies.load(),
    languagePolicies.load(),
  ]);
  process.env.LARK_BOT_REPLY_LANG = languagePolicies.get().plain;
  // Freeze the recovery set before the channel can deliver live events. A
  // message accepted after connect then belongs only to the live path and
  // cannot be pushed once more by the startup replay.
  const jobRecovery = await prepareDurableJobRecovery(jobs);

  const activeRuns = new ActiveRuns();
  const runPolicies = new RunPolicyStore(scopeSettings.values('runTimeoutMs'));
  const concurrencyStore = new ConcurrencyStore(scopeSettings.values('concurrency'));
  const retentionStore = new RetentionStore(scopeSettings.values('retention'));
  const approvals = new ApprovalRegistry();
  const questions = new QuestionRegistry();
  const permissions = new PermissionControl({
    store: permissionPolicies,
    activeRuns,
    approvals,
    agents,
  });
  const densityStore = new DensityStore(scopeSettings.values('density'));
  const chatBubbles = new ChatBubbles();
  const secretRequests = new SecretRequestRegistry({
    configured: () => Boolean(configStore.getProfile(profileName)?.accounts.appSecret),
    set: (value) => configStore.setAppSecret(profileName, value),
  });
  const accessManager = new AccessManager(configStore, profileName);
  /** Everyone whose messages the latest turn of a session worked on, its starter first. */
  const sessionSpeakers = new Map<string, Set<string>>();
  /** Sessions whose latest turn works on what an agent elsewhere handed over. */
  const handedOverSessions = new Set<string>();
  const defaultScopeConcurrency = env.scopeConcurrency;
  const defaultNotificationPreference = notificationPreferenceFor(env.notificationDefault);
  let streaming: StreamingChannel | undefined;
  const liveChannel = (): StreamingChannel => {
    if (!streaming) throw new Error('bridge channel is not ready');
    return streaming;
  };
  let larkChannel: LarkChannel | undefined;
  const stepNudges = new StepNudges({
    request: (options) => larkChannel!.rawClient.request(options),
    wanted: stepNudgeStore,
    locale: () => languagePolicies.get().plain === 'en' ? 'en_us' : 'zh_cn',
    linkTo: (chatId) => chatLink(activeProfile.tenant, chatId),
  });
  let commandContextFor: BridgeChannel['commandContextFor'] = () => undefined;
  const notificationDispatcher = new NotificationDispatcher({
    preferences: notificationPreferences,
    ...(defaultNotificationPreference
      ? { defaultPreference: { ...defaultNotificationPreference, events: [...defaultNotificationPreference.events] } }
      : {}),
    scopeDirectory,
    send: async (chatId, markdown, options) => {
      await liveChannel().sendMarkdown(chatId, markdown, options);
    },
    sinks: notificationSinks,
  });
  const replyDispatcher = new ReplyDispatcher({
    policies: replyPolicies,
    send: async (chatId, markdown, options) => {
      await liveChannel().sendMarkdown(chatId, markdown, options);
    },
  });
  const tasks = new RunningTasks(activeRuns, sessions);
  /** Whose rights a command of the agent has: the least privileged of those who spoke. */
  const actorForSession = (sessionId: string): string | undefined => {
    const speakers = [...sessionSpeakers.get(sessionId) ?? []];
    return speakers.find((speaker) => !accessManager.isAdmin(speaker)) ?? speakers[0];
  };
  const toolHandlers: ToolHandlers = {
    resolve: (target) => destinationOf(target, scopeDirectory, sessions),
    send: async (destination, payload) => {
      await liveChannel().sendMarkdown(destination.chatId, payload.text, {
        ...(destination.threadId ? { threadId: destination.threadId } : {}),
        ...(payload.mentions ? { mentions: payload.mentions } : {}),
      });
    },
    ask: buildAskHandler({
      sessions,
      tasks,
      scopeDirectory,
      questions,
      channel: {
        sendCard: async (chatId, card, options) => {
          return liveChannel().sendCard(chatId, card, options);
        },
        updateCard: async (messageId, card) => liveChannel().updateCard(messageId, card),
      },
    }),
    file: buildFileHandler({
      sessions,
      scopeDirectory,
      allowedRoots: (_sessionId, scope, workspace) => [
        workspace,
        join(paths.archivesDir(profileName), archiveScopeSlug(scope)),
        paths.logsDir(profileName),
      ],
      channel: {
        sendFile: async (chatId, fileName, content, options) => {
          await liveChannel().sendFile(chatId, fileName, content, options);
        },
      },
    }),
    startTask: buildStartTaskHandler({
      sessions,
      actorForSession,
      commandContext: (scope, senderId) => commandContextFor(scope, senderId),
    }),
    configure: buildConfigureHandler({
      sessions,
      tasks,
      scopeDirectory,
      approvals,
      permissionPolicies,
      activeRuns,
      onApprovalWaiting: (scope, toolName, task) => notificationDispatcher.scheduleApprovalReminder(scope, toolName, task),
      actorForSession,
      commandContext: (scope, senderId) => commandContextFor(scope, senderId),
      applyModel: async (scope, sessionId) => {
        const agent = agents.forScope(scope);
        // The turn goes on with the agent it started with, whichever one the next message goes to.
        if (sessions.agentForSession(sessionId) !== agent.id) return undefined;
        const model = agent.models.get(scope) ?? await defaultModelFor(scope);
        const route = model ? await agent.catalog.route(model) : undefined;
        return route && await agent.adapter.selectModel(sessionId, route)
          ? routeText(route)
          : undefined;
      },
      channel: {
        sendCard: async (chatId, card, options) => liveChannel().sendCard(chatId, card, options),
        updateCard: async (messageId, card) => liveChannel().updateCard(messageId, card),
      },
    }),
  };
  const tools = bridgeTools(toolHandlers);
  const toolServer: ToolServer = new ToolServer({
    instructions: AGENT_GUIDANCE,
    tools,
    sessionOf: (meta) => agents.toolCallSession(meta),
  });

  const reactions = new MessageReactions(() => streaming);
  const prepareMessage = async (message: QueuedMessage): Promise<{ text: string; images: string[] }> => {
    const attachments = await prepareAttachments(
      larkChannel,
      message,
      paths.mediaDir(profileName),
    );
    return {
      text: [message.content, ...attachments.textFileNotes].filter(Boolean).join('\n\n'),
      images: attachments.imagePaths,
    };
  };

  /** The model a scope uses when none was chosen in it. */
  const defaultModelFor = async (scope: string): Promise<string | undefined> => {
    const { catalog, models } = agents.forScope(scope);
    const ofRole = roleStore.roleForScope(scope)?.model;
    // A role can be used with every agent, but the provider of its model may only exist for some.
    // A bare name has to be listed: an agent may otherwise try any name with its default provider.
    if (ofRole && await catalog.route(ofRole).catch(() => undefined)) return ofRole;
    const chosen = models.default();
    if (chosen) return chosen;
    const route = await catalog.default().catch(() => undefined);
    return route && routeText(route);
  };

  /** Conversations that know the model of their role is not in use. */
  const toldOfRole = new Set<string>();

  /** Who works on a scope and with which model; undefined after telling the user why nobody can. */
  const resolveAgent = async (
    scope: string,
    first: Pick<QueuedMessage, 'chatId' | 'messageId'>,
  ): Promise<{ agent: Agent; provider?: string; model?: string } | undefined> => {
    const explain = async (zh: string, en: string): Promise<undefined> => {
      await streaming?.sendMarkdown(first.chatId, bilingualMarkdown(zh, en), { replyTo: first.messageId });
      return undefined;
    };
    const agent = await agents.ready(scope);
    if (!agent) {
      const { name, homepage } = agents.forScope(scope);
      return explain(
        `⚠️ 这台电脑上没有可用的 ${name}。按 ${homepage} 装好，或发 \`/agent\` 换一个，然后把消息再发一次。`,
        `⚠️ ${name} is not available on this computer. Install it from ${homepage}, or send \`/agent\` to use another one, then send your message again.`,
      );
    }
    const model = agent.models.get(scope) ?? await defaultModelFor(scope);
    const ofRole = roleStore.roleForScope(scope)?.model;
    if (ofRole && ofRole !== model && agent.models.get(scope) === undefined && !toldOfRole.has(`${scope} ${agent.id} ${ofRole}`)) {
      toldOfRole.add(`${scope} ${agent.id} ${ofRole}`);
      await explain(
        `ℹ️ 角色指定的模型 \`${ofRole}\` 在 ${agent.name} 里没有，这里改用${model ? ` \`${model}\`` : '它的默认模型'}。`,
        `ℹ️ ${agent.name} does not have the model \`${ofRole}\` of this role, so ${model ? `\`${model}\`` : 'its default model'} is used here.`,
      );
    }
    if (!model) return { agent };
    let route: AgentModelRoute | undefined;
    try {
      route = await agent.catalog.route(model);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return explain(
        `⚠️ 问不到 ${agent.name} 有哪些模型，无法确定 \`${model}\` 走哪个服务商：${reason}`,
        `⚠️ ${agent.name} did not say which models it has, so there is no route for model \`${model}\`: ${reason}`,
      );
    }
    if (!route) {
      return explain(
        `⚠️ ${agent.name} 里没有模型 \`${model}\`。发 \`/model\` 换一个。`,
        `⚠️ ${agent.name} does not have the model \`${model}\`. Send \`/model\` to pick another one.`,
      );
    }
    return { agent, ...route };
  };

  /** Everything a run needs besides its messages. */
  const runInputFor = (
    scope: string,
    agent: Agent,
    target: { chatId: string; messageId?: string; threadId?: string | undefined; chatMode?: string; chatType?: string; workspaceCwd: string },
  ): RunFlowInput => {
    if (!streaming) throw new Error('bridge channel is not ready');
    const role = roleStore.roleForScope(scope);
    const scopeOwner = memberOwnerForScope(scope, target.chatId);
    const chatMode = target.chatMode ?? target.chatType ?? 'group';
    return {
      scope,
      chatId: target.chatId,
      messages: [],
      agent,
      sessions,
      workspaces,
      workspaceCwd: target.workspaceCwd,
      activeRuns,
      runPolicies,
      archiver,
      ...(role === undefined ? {} : { role }),
      approvals,
      permissionPolicies,
      onApprovalWaiting: (approvalScope, toolName, task) =>
        notificationDispatcher.scheduleApprovalReminder(approvalScope, toolName, task),
      questions,
      densityStore,
      stepNudges,
      channel: streaming,
      chatBubbles,
      defaultWorkspace,
      ...(target.messageId ? { replyTo: target.messageId } : {}),
      ...(target.threadId ? { threadId: target.threadId } : {}),
      quoteOnce: chatMode === 'p2p',
      deliverFinalReply: (replyScope, chatId, markdown, options) =>
        replyDispatcher.deliver(replyScope, chatId, markdown, options),
      ...(scopeOwner ? { scopeOwner } : {}),
      runTimeoutMs: activeProfile.preferences.runTimeoutMs ?? env.runTimeoutMs,
      maxConcurrency: concurrencyStore.get(scope) ?? defaultScopeConcurrency,
      retention: retentionStore.get(scope) ?? env.retentionMsgs,
      ...(activeProfile.preferences.stopGraceMs === undefined
        ? {}
        : { stopGraceMs: activeProfile.preferences.stopGraceMs }),
      chatType: chatMode as 'p2p' | 'group' | 'topic',
      answerLanguage: languagePolicies.get().agent,
    };
  };

  const jellit: JellitLink = new JellitLink({
    file: paths.profilePath(profileName, 'jellit.json'),
    ask: (task, { chatId, scope }) => liveChannel().sendCard(chatId, renderHandedTaskCard(task, {
      scope, agent: agents.forScope(scope).name, cwd: workspaces.cwdFor(scope) ?? defaultWorkspace, from: jellit.paired!.name,
    })),
    settle: async (task) => { await settleCard(liveChannel(), task.messageId, handedTaskText(task)); },
    begin: async (task, { person, chatId, scope }) => {
      const message: QueuedMessage = {
        messageId: task.messageId!, chatId, chatType: 'p2p', chatMode: 'p2p', senderId: person, senderType: 'user',
        content: `${task.title}\n\n${task.what}`, rawContentType: 'text', resources: [], mentions: [], mentionAll: false, mentionedBot: true,
        createTime: Date.now(), workspaceCwd: workspaces.cwdFor(scope) ?? defaultWorkspace, handedOver: true,
      };
      await jobs.enqueue(durableMessageFor(message, scope));
      pending.push(scope, message);
    },
    stop: async (runId, { scope }) => { await activeRuns.interruptRun(scope, runId); },
    onUnpaired: async ({ chatId }) => {
      await liveChannel().sendMarkdown(chatId, bilingualMarkdown('JellIt 那边断开了，不会再有事交过来。', 'JellIt has disconnected and will hand over nothing more.'));
    },
  });

  const pending: PendingQueue<QueuedMessage> = new PendingQueue<QueuedMessage>(
    DEBOUNCE_MS,
    async (scope, batch) => {
      if (!streaming) return;
      const first = batch[0];
      if (!first) return;
      let ledgerMessageIds: string[] = [];
      let ledgerState: 'completed' | 'failed' | 'interrupted' = 'failed';
      let ledgerError: string | undefined;
      let ledgerClaimed = false;
      let run: ActiveRunHandle | undefined;
      const task = steering.prepareTask(scope, first.workspaceCwd);
      try {
        const { selected, deferred } = turnBatch([first, ...batch.slice(1)], (messageId) => jellit.handed(messageId));
        ledgerMessageIds = selected.map((message) => message.messageId);
        for (const message of deferred) pending.push(scope, message);
        await activeRuns.whenBelow(scope, concurrencyStore.get(scope) ?? defaultScopeConcurrency);
        ledgerClaimed = await claimJobDispatch({
          jobs,
          messageIds: ledgerMessageIds,
          runId: `dispatch-${randomUUID()}`,
          first,
          channel: streaming,
        });
        if (!ledgerClaimed) return;
        const prepared = await prepareTurn(selected, (message) => {
          void reactions.set(message.messageId, 'Typing');
          return prepareMessage(message);
        }, () => jellit.calledOff(first.messageId));
        if (prepared === undefined) {
          ledgerState = 'interrupted';
          return;
        }
        const speakers = new Set(selected.map(({ senderId }) => senderId ?? ''));
        const collaborationPeers = await fleet.peersFor(profileName);
        const worker = await resolveAgent(scope, first);
        if (worker === undefined) return;
        const runInput: RunFlowInput = {
          ...runInputFor(scope, worker.agent, { ...first, workspaceCwd: first.workspaceCwd }),
          messages: prepared.map(({ text }) => text),
          images: prepared.flatMap(({ images }) => images),
          ...(collaborationPeers.length > 0 ? { collaborationPeers } : {}),
          ...worker,
          speakers,
          handedOver: selected.every((message) => message.handedOver === true),
          // JellIt has been told how it ended and would have to hand it over again.
          ...(jellit.handed(first.messageId) ? {} : { retryIds: ledgerMessageIds }),
          onStarted: (started) => {
            run = started;
            task.started();
            void jellit.started(first.messageId, started).catch((error: unknown) => log.fail('jellit', error, { step: 'stop' }));
          },
          onEvent: (event) => {
            jellit.step(first.messageId, event, (name, input) => toolGlance(name, input, languagePolicies.get().plain === 'en' ? 'en_us' : 'zh_cn'));
          },
          onCheckpoint: (checkpoint) => {
            if (checkpoint.nativeSessionId) {
              sessionSpeakers.set(checkpoint.nativeSessionId, speakers);
              if (run?.handedOver) handedOverSessions.add(checkpoint.nativeSessionId);
              else handedOverSessions.delete(checkpoint.nativeSessionId);
            }
            return jobs.checkpoint(
              ledgerMessageIds,
              {
                stage: checkpoint.stage,
                ...(checkpoint.detail ? { detail: checkpoint.detail } : {}),
                ...(checkpoint.nativeSessionId
                  ? { nativeSessionId: checkpoint.nativeSessionId }
                  : {}),
              },
              checkpoint.runId,
            );
          },
        };
        const outcome = await runAgentBatch(runInput);
        ledgerState = outcome === 'completed'
          ? 'completed'
          : outcome === 'interrupted'
            ? 'interrupted'
            : 'failed';
      } catch (error) {
        ledgerError = error instanceof Error ? error.message : String(error);
        log.fail('run', error, { scope, messageId: first.messageId });
        const reason = redactSecrets(ledgerError).slice(0, 500);
        await streaming.sendMarkdown(
          first.chatId,
          bilingualMarkdown(`⚠️ 这条消息没能处理：${reason}`, `⚠️ This message could not be processed: ${reason}`),
          { replyTo: first.messageId },
        );
      } finally {
        task.ended();
        await jellit.ended(first.messageId, ledgerState, ledgerError ?? run?.lastSaid?.());
        for (const messageId of ledgerMessageIds) void reactions.clear(messageId);
        if (ledgerClaimed) {
          await persistJobTerminalAndNotify({
            jobs,
            messageIds: ledgerMessageIds,
            state: ledgerState,
            ...(ledgerError ? { error: ledgerError } : {}),
            first,
            channel: streaming,
            scope,
            notify: (notificationScope, event) => notificationDispatcher.notify(
              notificationScope,
              event,
              run ? taskOf(run) : { cwd: first.workspaceCwd, request: first.content },
            ),
          });
        }
      }
    },
    (scope) => concurrencyStore.get(scope) ?? defaultScopeConcurrency,
  );
  const steering = new Steering({
    activeRuns,
    pending,
    jobs,
    policies: replyPolicies,
    reactions,
    prepare: prepareMessage,
    agentOf: (scope) => agents.forScope(scope).id,
  });
  agents.onFollowUp((agent, followUp) => {
    const scope = sessions.scopeForSession(followUp.sessionId);
    const workspaceCwd = sessions.workspaceForSession(followUp.sessionId);
    const target = scope === undefined ? undefined : scopeDirectory.entry(scope);
    if (scope === undefined || workspaceCwd === undefined || target === undefined) {
      log.warn('follow-up', 'no-destination', { sessionId: followUp.sessionId });
      // Nobody could see or stop it, and a goal would go on for many rounds.
      void followUp.run.stop();
      return;
    }
    const speakers = sessionSpeakers.get(followUp.sessionId);
    void presentFollowUp({
      ...runInputFor(scope, agent, { ...target, workspaceCwd }),
      ...(speakers ? { speakers } : {}),
      handedOver: handedOverSessions.has(followUp.sessionId),
      provider: followUp.provider,
      model: followUp.model,
    }, { run: followUp.run, sessionId: followUp.sessionId, workspaceCwd })
      .catch((error: unknown) => log.fail('follow-up', error, { scope }));
  });

  const channelInput: Parameters<typeof startChannel>[0] = {
    appId: activeProfile.accounts.appId,
    appSecret: activeProfile.accounts.appSecret,
    tenant: activeProfile.tenant,
    agents,
    sessions,
    workspaces,
    activeRuns,
    runPolicies,
    concurrencyStore,
    defaultScopeConcurrency,
    retentionStore,
    roleStore,
    isolationStore,
    scopeDirectory,
    overviewFile: paths.profilePath(profileName, 'overview.json'),
    quickCommandsFile: paths.profilePath(profileName, 'quick-commands.json'),
    archiver,
    defaultRetention: env.retentionMsgs,
    archiveMax: env.archiveMax,
    archiveMaxAgeDays: env.archiveMaxAgeDays,
    approvals,
    permissionPolicies,
    permissions,
    chatBubbles,
    reactions,
    steer: (scope, message) => steering.accept(scope, message),
    notificationPreferences,
    notificationChannels,
    notificationSinks,
    faultNotifier: (scope, title) => notificationDispatcher.notifyUrgent(scope, title),
    ...(defaultNotificationPreference
      ? { defaultNotificationPreference: { ...defaultNotificationPreference, events: [...defaultNotificationPreference.events] } }
      : {}),
    replyPolicies,
    languagePolicies,
    questions,
    secretRequests,
    densityStore,
    stepNudgeStore,
    groupConsent,
    defaultRunTimeoutMs: activeProfile.preferences.runTimeoutMs ?? env.runTimeoutMs,
    resolveDefaultModel: defaultModelFor,
    accessManager,
    pending,
    defaultWorkspace,
    accessDefaultDeny: env.accessDefaultDeny,
    eventFreshnessMs: env.eventFreshnessMs,
    groupNoAt: env.groupNoAt,
    isTrustedBot: (openId) => fleet.isTrustedPeer(openId, profileName),
    botHandoffMax: env.botHandoffMax,
    handoffGuard,
    channelUpdates,
    restarts,
    jellit,
    pauseGoals: (scopes) => agents.pauseGoals((sessionId) => scopes.includes(sessions.scopeForSession(sessionId) ?? '')),
    nativeCommand: async (target, line, { create }) => {
      const worker = await resolveAgent(target.scope, target);
      if (worker === undefined) return undefined;
      return runNativeCommand(
        {
          ...runInputFor(target.scope, worker.agent, { ...target, workspaceCwd: workspaces.cwdFor(target.scope) ?? defaultWorkspace }),
          ...worker,
        },
        line,
        create,
        (sessionId) => {
          const speakers = sessionSpeakers.get(sessionId) ?? new Set();
          sessionSpeakers.set(sessionId, speakers.add(target.senderId ?? ''));
          handedOverSessions.delete(sessionId);
          // A goal goes on in turns of its own; this line is all a person said about it.
          if (!create) return;
          const run = activeRuns.list(target.scope).find((candidate) => candidate.sessionId?.() === sessionId);
          if (run) run.addition = line;
          else activeRuns.rememberTask(sessionId, { request: line });
        },
      );
    },
    jobs,
    createDiagnosticBundle: async (request) => {
      const service = new ServiceManager({ profile: profileName, paths });
      const serviceStatus = await service.status().catch(() => undefined);
      return createDiagnosticBundle({
        version: currentVersion(),
        node: process.version,
        platform: `${process.platform}/${process.arch}`,
        profile: profileName,
        tenant: activeProfile.tenant,
        agents: (await agents.check()).map(({ agent, ok, version }) => `${agent.id} ${ok ? version ?? 'unknown version' : 'unavailable'}`),
        config: {
          credentialsConfigured: Boolean(activeProfile.accounts.appId && activeProfile.accounts.appSecret),
          allowedUsers: activeProfile.access.allowedUsers.length,
          allowedChats: activeProfile.access.allowedChats.length,
          admins: activeProfile.access.admins.length,
          groupNoAt: env.groupNoAt,
        },
        request,
        ...(serviceStatus
          ? {
              service: {
                installed: serviceStatus.installed,
                state: serviceStatus.state,
                platform: serviceStatus.platform,
                autostartEnabled: serviceStatus.autostartEnabled,
                detail: serviceStatus.detail,
              },
            }
          : {}),
        runtimeLogs: log.recent(200),
        knownSecrets: [
          activeProfile.accounts.appSecret,
          ...knownSecretsFromEnv(process.env),
        ],
        homeDir: homedir(),
      });
    },
    ...(options.createChannel ? { createChannel: options.createChannel } : {}),
    channelPingTimeoutSec: env.channelPingTimeoutSec,
    channelKeepalive: env.channelKeepalive,
    channelKeepaliveMs: env.channelKeepaliveMs,
    channelHealthPollMs: env.channelHealthPollMs,
    onChannelUnrecoverable: (error) => {
      // Last-resort self-heal: the persistent channel could not
      // be restored by the SDK's ping timeout or the app-level keepalive. Exit
      // non-zero so the managed service starts over with a fresh WebSocket.
      log.fail('engine', 'channel-unrecoverable', {
        error: error instanceof Error ? error.message : String(error),
      });
      void (async () => {
        await agents.dispose();
        process.exit(1);
      })();
    },
  };
  if (activeProfile.preferences.stopGraceMs !== undefined) {
    channelInput.stopGraceMs = activeProfile.preferences.stopGraceMs;
  }
  // Before the first message, which may start the agent and hand it the tools.
  await toolServer.start();
  const bridge = await startChannel(channelInput).catch(async (error: unknown) => {
    await toolServer.stop();
    await agents.dispose();
    throw error;
  });
  streaming = chatBubbles.watch(adaptLarkChannel(bridge.channel));
  larkChannel = bridge.channel;
  // Scanning the QR code names an admin; a bot set up with an existing app has none yet.
  if (accessManager.snapshot().admins.length === 0) {
    const owner = await appOwner(bridge.channel, activeProfile.accounts.appId)
      .catch((error: unknown) => { log.warn('access', 'app-owner-unknown', { error }); });
    if (owner) await accessManager.addAdmin(owner);
  }
  const [owner] = accessManager.snapshot().admins;
  if (owner) {
    await permissionNotice.tell((text) => liveChannel().sendMarkdown(owner, text))
      .catch((error: unknown) => { log.warn('access', 'permission-notice-failed', { error }); });
  }
  // The first card that lists models should not have to wait for the agent to start.
  void agents.check()
    .then((found) => found.some(({ agent, ok }) => ok && agent === agents.default()) ? agents.default().catalog.listing() : undefined)
    .catch((error: unknown) => log.warn('agents', 'warm-up-failed', { error }));
  commandContextFor = bridge.commandContextFor;
  if (typeof bridge.channel.getBotIdentity === 'function') {
    const identity = bridge.channel.getBotIdentity();
    try {
      await fleet.registerIdentity(profileName, {
        openId: identity.openId,
        ...(identity.name ? { name: identity.name } : {}),
      });
    } catch (error) {
      await bridge.disconnect();
      await toolServer.stop();
      await agents.dispose();
      throw error;
    }
  } else {
    log.warn('fleet', 'identity-unavailable', {
      profile: profileName,
      error: 'channel does not expose getBotIdentity',
    });
  }
  await recoverDurableJobs(jobRecovery, jobs, pending, streaming, sessions);
  await jellit.start((messageId) => {
    const state = jobs.stateOf(messageId);
    return state === 'completed' ? 'done' : state === 'queued' || state === 'running' ? undefined : state === 'interrupted' ? 'stopped' : 'failed';
  });
  const heartbeat = startHeartbeat(
    paths.profilePath(profileName, 'guardian', 'heartbeat.json'),
    process.pid,
    env.heartbeatMs,
    () => bridge.channelHealth?.(),
  );
  const deliverUpdateResult = (): Promise<boolean> => updateHandoff.deliverResult(async (state) => {
    const hint = updateFailureHint(state.errorCode ?? 'failed');
    await liveChannel().sendMarkdown(
      state.route.chatId,
      state.status === 'succeeded'
        ? bilingualMarkdown(
            `✅ HailIt 已更新到 \`${state.targetVersion}\`。`,
            `✅ HailIt was updated to \`${state.targetVersion}\`.`,
          )
        : bilingualMarkdown(
            `⚠️ HailIt 没能更新到 \`${state.targetVersion}\`。${hint.zh}`,
            `⚠️ HailIt could not be updated to \`${state.targetVersion}\`. ${hint.en}`,
          ),
      {
        ...(state.route.messageId ? { replyTo: state.route.messageId } : {}),
        ...(state.route.threadId ? { threadId: state.route.threadId } : {}),
      },
    );
    if (state.status === 'failed') {
      log.warn('upgrade', 'channel-update-failed', { id: state.id, targetVersion: state.targetVersion, error: state.error });
    }
  });
  // Version equality only proves that replacement files were loaded. Mark the
  // handoff successful after the channel and the heartbeat are ready so a bot
  // that fails during startup cannot report success.
  const settleUpdate = (): void => {
    void updateHandoff.reconcile(runningVersion).then(deliverUpdateResult)
      .catch((error: unknown) => log.fail('upgrade', error, { step: 'deliver-result' }));
  };
  settleUpdate();
  const updateResultTimer = setInterval(settleUpdate, 2_000);
  updateResultTimer.unref();
  void restarts.deliver(async (route) => {
    await liveChannel().sendMarkdown(
      route.chatId,
      bilingualMarkdown(`✅ 已重启，当前版本 \`${currentVersion()}\`。`, `✅ Restarted, running version \`${currentVersion()}\`.`),
      { replyTo: route.messageId, ...(route.threadId ? { threadId: route.threadId } : {}) },
    );
  }).catch((error: unknown) => log.fail('restart', error, { step: 'deliver-result' }));
  // Periodic new-version detection: logs by default; pushes a
  // Feishu notification when LARK_BOT_UPGRADE_NOTIFY=1 and a target chat is
  // configured.
  const updateNotifier = new UpdateNotifier({
    current: currentVersion(),
    notify: env.upgradeNotify,
    notifyChat: env.upgradeNotifyChat,
    intervalMs: env.upgradeCheckIntervalMs,
    send: async (chatId, markdown) => {
      if (!streaming) return;
      await streaming.sendMarkdown(chatId, markdown);
    },
    log: {
      warn: (category, event, fields) =>
        log.warn(category, event, fields as Record<string, unknown>),
    },
  });
  updateNotifier.start();

  const startedAt = new Date().toISOString();
  log.info('cli', 'started', {
    profile: profileName,
    home: paths.root,
    tenant: activeProfile.tenant,
    workspace: defaultWorkspace,
    mode: 'engine',
  });

  let stopped = false;
  return {
    profile: profileName,
    home: paths.root,
    status: () => ({
      state: stopped ? 'stopped' : 'running',
      profile: profileName,
      home: paths.root,
      defaultAgent: agents.default().id,
      startedAt,
      workspace: defaultWorkspace,
    }),
    stop: async () => {
      if (stopped) return;
      stopped = true;
      heartbeat.stop();
      clearInterval(updateResultTimer);
      updateNotifier.stop();
      jellit.stop();
      await toolServer.stop();
      await bridge.disconnect();
      await agents.dispose();
      await Promise.all([
        sessions.flush(),
        workspaces.flush(),
        roleStore.flush(),
        scopeDirectory.flush(),
        isolationStore.flush(),
        permissionPolicies.flush(),
        notificationPreferences.flush(),
        replyPolicies.flush(),
        jobs.flush(),
      ]);
    },
  };
}

function notificationPreferenceFor(
  value: RuntimeEnv['notificationDefault'],
): NotificationPreference | undefined {
  if (value === 'off') return undefined;
  return {
    events: value === 'all'
      ? ['completed', 'failed', 'approval']
      : ['completed', 'failed'],
    mentionUserIds: [],
    sinks: [],
    approvalReminderMs: 10 * 60_000,
  };
}

export async function runBot(options: StartOptions & { envFile?: string }): Promise<void> {
  if (options.envFile) Object.assign(process.env, await readServiceEnv(options.envFile));
  const env = loadRuntimeEnv(mergeStartEnv(options));
  const profileName = options.profile ?? 'default';
  const engine = await startBridgeEngine({
    env,
    profileName,
    allowOnboarding: process.stdout.isTTY === true,
  });
  process.stdout.write(`HailIt 已启动，profile=${profileName}\n`);
  await waitForShutdown();
  await engine.stop();
  // A service manager waits for this process, and the command that restarts the service may be its child.
  process.exit();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function waitForShutdown(): Promise<void> {
  return new Promise((resolve) => {
    const shutdown = (): void => {
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      resolve();
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });
}
