import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GroupConsent } from '../../src/bot/group-consent.js';
import { hubOf } from '../fixtures/agent.js';
import { jellitSide } from '../fixtures/jellit.js';
import { describe, expect, it, vi } from 'vitest';
import type {
  LarkChannel,
  LarkChannelOptions,
  NormalizedMessage,
  SendOptions,
} from '@larksuite/channel';
import { ActiveRuns } from '../../src/bot/active-runs.js';
import { ApprovalRegistry } from '../../src/bot/approvals.js';
import { ConcurrencyStore } from '../../src/bot/concurrency-store.js';
import { QuestionRegistry } from '../../src/bot/questions.js';
import { RetentionStore } from '../../src/bot/retention-store.js';
import { RoleStore } from '../../src/bot/role-store.js';
import { RunPolicyStore } from '../../src/bot/run-policy.js';
import { AccessManager } from '../../src/config/access-manager.js';
import { ConfigStore } from '../../src/config/profile-store.js';
import { startChannel } from '../../src/bridge/channel.js';
import { SessionStore } from '../../src/session/store.js';
import { WorkspaceStore } from '../../src/workspace/store.js';
import { JobLedger } from '../../src/bot/job-ledger.js';

type Handlers = Record<string, (...args: never[]) => unknown>;

function makeChannel(): {
  channel: LarkChannel;
  handlers: Handlers;
  sent: Array<{ chatId: string; input: unknown; options: SendOptions | undefined }>;
  updatedCards: Array<{ messageId: string; card: object }>;
  recalled: string[];
  chatGet: ReturnType<typeof vi.fn>;
  createChannel: (options?: LarkChannelOptions) => LarkChannel;
  createOptions: Record<string, unknown> | undefined;
} {
  const handlers: Handlers = {};
  const sent: Array<{ chatId: string; input: unknown; options: SendOptions | undefined }> = [];
  const recalled: string[] = [];
  const updatedCards: Array<{ messageId: string; card: object }> = [];
  const chatGet = vi.fn().mockResolvedValue({ data: {} });

  const channel = {
    rawClient: { im: { v1: { chat: { get: chatGet } } } },
    on(next: Handlers) {
      Object.assign(handlers, next);
    },
    updatePolicy: vi.fn(),
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    send: vi.fn().mockImplementation(
      async (chatId: string, input: unknown, options?: SendOptions) => {
        sent.push({ chatId, input, options });
        return { messageId: 'sent-message-id' };
      },
    ),
    stream: vi.fn().mockResolvedValue(undefined),
    updateCard: vi.fn().mockImplementation(async (messageId: string, card: object) => {
      updatedCards.push({ messageId, card });
    }),
    recallMessage: vi.fn().mockImplementation(async (messageId: string) => {
      recalled.push(messageId);
    }),
  } as unknown as LarkChannel;

  let createOptions: Record<string, unknown> | undefined;
  return {
    channel,
    handlers,
    sent,
    updatedCards,
    recalled,
    chatGet,
    get createOptions() {
      return createOptions;
    },
    createChannel: (options) => {
      createOptions = options as Record<string, unknown> | undefined;
      return channel;
    },
  };
}

function message(overrides: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return {
    messageId: 'msg-1',
    chatId: 'chat-1',
    chatType: 'p2p',
    senderId: 'user-1',
    content: 'hello',
    rawContentType: 'text',
    resources: [],
    mentions: [],
    mentionAll: false,
    mentionedBot: false,
    createTime: 1,
    ...overrides,
  };
}

/** Access rules of a bot whose owner configured no allowlist. */
async function openAccess(): Promise<AccessManager> {
  const config = new ConfigStore(':memory:');
  await config.load();
  await config.saveProfile('default', { tenant: 'feishu', appId: 'cli_test', appSecret: 'secret' });
  return new AccessManager(config, 'default');
}

describe('startChannel', () => {
  it('lets only the bound profile admin confirm an update card and starts the update', async () => {
    const fake = makeChannel();
    const decide = vi.fn().mockResolvedValue({
      kind: 'started', targetVersion: '0.19.0',
    });
    await startChannel({
      appId: 'cli_test', appSecret: 'secret', tenant: 'feishu', agents: hubOf(),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(), defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(), roleStore: new RoleStore(':memory:'),
      archiver: { archive: vi.fn(), list: vi.fn().mockResolvedValue([]), prune: vi.fn().mockResolvedValue(0) } as never,
      defaultRetention: 40, archiveMax: 50, archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast', channelUpdates: { check: vi.fn(), decide } as never,
      accessManager: { isAdmin: (id: string) => id === 'ou_admin', subscribe: vi.fn(), snapshot: () => ({ allowedUsers: [], allowedChats: [], admins: ['ou_admin'] }) } as never,
      pending: { push: vi.fn(), size: vi.fn().mockReturnValue(0), isFlushing: vi.fn().mockReturnValue(false) } as never,
      defaultWorkspace: '/tmp/project', createChannel: fake.createChannel,
    });

    const handle = fake.handlers.cardAction as (event: unknown) => Promise<{ toast?: { type: string } } | undefined>;
    const rejected = await handle({
      chatId: 'chat-1', messageId: 'upgrade-card', operator: { openId: 'ou_other' },
      action: { value: { cmd: 'channel-upgrade', decision: 'confirm', offerId: 'offer-1', scope: 'chat-1', actorId: 'ou_admin' } },
    });
    expect(rejected?.toast?.type).toBe('error');
    expect(decide).not.toHaveBeenCalled();

    const accepted = await handle({
      chatId: 'chat-1', messageId: 'upgrade-card', operator: { openId: 'ou_admin' },
      action: { value: { cmd: 'channel-upgrade', decision: 'confirm', offerId: 'offer-1', scope: 'chat-1', actorId: 'ou_admin' } },
    });
    expect(accepted?.toast?.type).toBe('success');
    expect(decide).toHaveBeenCalledWith({
      offerId: 'offer-1', scope: 'chat-1', actorId: 'ou_admin', decision: 'confirm',
      route: { chatId: 'chat-1', messageId: 'upgrade-card' },
    });

    decide.mockResolvedValueOnce({
      kind: 'busy', targetVersion: '0.19.0', startedAt: new Date(Date.now() - 4.5 * 60_000).toISOString(),
    });
    const busy = await handle({
      chatId: 'chat-1', messageId: 'older-card', operator: { openId: 'ou_admin' },
      action: { value: { cmd: 'channel-upgrade', decision: 'confirm', offerId: 'offer-0', scope: 'chat-1', actorId: 'ou_admin' } },
    });
    expect(JSON.stringify(busy)).toContain('正在更新到 0.19.0，已进行 4 分钟');
  });

  it('refuses every card action from someone removed from the allowlist', async () => {
    const fake = makeChannel();
    await startChannel({
      appId: 'cli_test', appSecret: 'secret', tenant: 'feishu', agents: hubOf(),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(), defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(), roleStore: new RoleStore(':memory:'),
      archiver: { archive: vi.fn(), list: vi.fn().mockResolvedValue([]), prune: vi.fn().mockResolvedValue(0) } as never,
      defaultRetention: 40, archiveMax: 50, archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: { isAdmin: () => false, subscribe: vi.fn(), snapshot: () => ({ allowedUsers: ['ou_owner'], allowedChats: ['chat-other'], admins: [] }) } as never,
      pending: { push: vi.fn(), size: vi.fn().mockReturnValue(0), isFlushing: vi.fn().mockReturnValue(false) } as never,
      defaultWorkspace: '/tmp/project', createChannel: fake.createChannel,
    });

    const handle = fake.handlers.cardAction as (event: unknown) => Promise<{ toast?: { type: string } } | undefined>;
    const rejected = await handle({
      chatId: 'chat-1', messageId: 'mode-card', operator: { openId: 'user-1' },
      action: { value: { cmd: 'console', line: '/new', scope: 'chat-1' } },
    });
    expect(rejected?.toast?.type).toBe('error');
  });

  it('applies allowlist changes to the open connection', async () => {
    const fake = makeChannel();
    const accessManager = await openAccess();
    await startChannel({
      appId: 'cli_test', appSecret: 'secret', tenant: 'feishu', agents: hubOf(),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(), defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(), roleStore: new RoleStore(':memory:'),
      archiver: { archive: vi.fn(), list: vi.fn().mockResolvedValue([]), prune: vi.fn().mockResolvedValue(0) } as never,
      defaultRetention: 40, archiveMax: 50, archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager,
      pending: { push: vi.fn(), size: vi.fn().mockReturnValue(0), isFlushing: vi.fn().mockReturnValue(false) } as never,
      defaultWorkspace: '/tmp/project', createChannel: fake.createChannel,
    });

    expect(fake.createOptions).toMatchObject({ policy: { dmMode: 'open' } });
    await accessManager.addUser('ou_new');
    expect(fake.channel.updatePolicy).toHaveBeenLastCalledWith({
      dmMode: 'allowlist', dmAllowlist: ['ou_new'], groupAllowlist: [],
    });
    await accessManager.addChat('oc_new');
    expect(fake.channel.updatePolicy).toHaveBeenLastCalledWith(expect.objectContaining({ groupAllowlist: ['oc_new'] }));
  });

  it('authorizes reply policy changes from the current Feishu group manager list', async () => {
    const fake = makeChannel();
    fake.chatGet.mockResolvedValue({
      data: { owner_id: 'ou_owner', user_manager_id_list: ['ou_manager'] },
    });
    const replyPolicies = {
      get: () => ({ mergeWindowMs: 0, maxBatchSize: 1, minIntervalMs: 0, dedupeWindowMs: 0 }),
      isConfigured: () => false,
      set: vi.fn().mockResolvedValue(undefined),
    };
    await startChannel({
      appId: 'cli_test', appSecret: 'secret', tenant: 'feishu', agents: hubOf(),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(), defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(), roleStore: new RoleStore(':memory:'),
      archiver: { archive: vi.fn(), list: vi.fn().mockResolvedValue([]), prune: vi.fn().mockResolvedValue(0) } as never,
      defaultRetention: 40, archiveMax: 50, archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: { isAdmin: () => false, subscribe: vi.fn(), snapshot: () => ({ allowedUsers: [], allowedChats: [], admins: [] }) } as never,
      pending: { push: vi.fn(), size: vi.fn().mockReturnValue(0), isFlushing: vi.fn().mockReturnValue(false) } as never,
      replyPolicies: replyPolicies as never,
      defaultWorkspace: '/tmp/project', createChannel: fake.createChannel,
    });

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(message({
      messageId: 'manager-command', chatType: 'group', chatMode: 'group',
      senderId: 'ou_manager', mentionedBot: true, content: '/replies set merge=5',
    }));

    expect(fake.chatGet).toHaveBeenCalledWith({
      params: { user_id_type: 'open_id' },
      path: { chat_id: 'chat-1' },
    });
    expect(replyPolicies.set).toHaveBeenCalledWith('chat-1', {
      mergeWindowMs: 5_000,
      maxBatchSize: 1,
      minIntervalMs: 0,
      dedupeWindowMs: 0,
    });
  });

  it('accepts only trusted bot @ handoffs, bypasses slash commands and enforces the shared guard', async () => {
    const fake = makeChannel();
    const pending = {
      push: vi.fn(), size: vi.fn().mockReturnValue(0),
      isFlushing: vi.fn().mockReturnValue(false),
    };
    const handoffGuard = {
      recordHuman: vi.fn().mockResolvedValue(undefined),
      recordBot: vi.fn()
        .mockResolvedValueOnce({ allowed: true, firstTrip: false, count: 1 })
        .mockResolvedValueOnce({ allowed: false, firstTrip: true, count: 5 }),
    };
    await startChannel({
      appId: 'cli_test', appSecret: 'secret', tenant: 'feishu', agents: hubOf(),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(), defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(), roleStore: new RoleStore(':memory:'),
      archiver: { archive: vi.fn(), list: vi.fn().mockResolvedValue([]), prune: vi.fn().mockResolvedValue(0) } as never,
      defaultRetention: 40, archiveMax: 50, archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: await openAccess(),
      pending: pending as never, defaultWorkspace: '/tmp/project',
      isolationStore: { get: () => 'member' } as never,
      botHandoffMax: 4,
      isTrustedBot: async (openId) => openId === 'ou_reviewer_bot',
      handoffGuard,
      createChannel: fake.createChannel,
    });

    const handle = fake.handlers.message as (msg: NormalizedMessage) => Promise<void>;
    await handle(message({
      messageId: 'unknown-bot', chatType: 'group', senderType: 'bot', senderIsBot: true,
      senderId: 'ou_unknown_bot', mentionedBot: true, content: 'take over',
    }));
    expect(pending.push).not.toHaveBeenCalled();
    expect(handoffGuard.recordBot).not.toHaveBeenCalled();

    await handle(message({
      messageId: 'trusted-bot', chatType: 'group', senderType: 'bot', senderIsBot: true,
      senderId: 'ou_reviewer_bot', senderName: 'Reviewer Bot', mentionedBot: true,
      content: '/status please review commit abc',
    }));
    expect(pending.push).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      content: '[来自可信机器人 Reviewer Bot 的交接]\n/status please review commit abc',
    }));
    expect(fake.sent).toHaveLength(0);

    await handle(message({
      messageId: 'trusted-bot-limit', chatType: 'group', senderType: 'bot', senderIsBot: true,
      senderId: 'ou_reviewer_bot', mentionedBot: true, content: 'another handoff',
    }));
    expect(JSON.stringify(fake.sent.at(-1)?.input)).toContain('4 轮上限');
    expect(pending.push).toHaveBeenCalledTimes(1);

    await handle(message({
      messageId: 'human-reset', chatType: 'group', senderType: 'user', senderIsBot: false,
      senderId: 'ou_human', mentionedBot: false, content: 'I am taking over',
    }));
    expect(handoffGuard.recordHuman).toHaveBeenCalledWith('chat-1');
    expect(pending.push).toHaveBeenCalledTimes(1);
  });

  it('refreshes a status card in place with the latest scope metrics', async () => {
    const fake = makeChannel();
    const sessions = new SessionStore(':memory:');
    sessions.set('chat-1', 'test', 'session-1', '/tmp/project');
    sessions.recordUsage('chat-1', '/tmp/project', { inputTokens: 25, outputTokens: 5 });
    sessions.recordContextUsage('chat-1', '/tmp/project', {
      usedTokens: 40,
      contextWindow: 100,
      sessionId: 'session-1',
      model: 'alpha/fast',
    });

    await startChannel({
      appId: 'cli_test',
      appSecret: 'secret',
      tenant: 'feishu',
      agents: hubOf(),
      sessions,
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(),
      defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(),
      roleStore: new RoleStore(':memory:'),
      archiver: {
        archive: vi.fn(),
        list: vi.fn().mockResolvedValue([]),
        prune: vi.fn().mockResolvedValue(0),
      } as never,
      defaultRetention: 40,
      archiveMax: 50,
      archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: await openAccess(),
      pending: {
        push: vi.fn(),
        size: vi.fn().mockReturnValue(0),
        isFlushing: vi.fn().mockReturnValue(false),
      } as never,
      defaultWorkspace: '/tmp/project',
      createChannel: fake.createChannel,
    });

    const response = await (fake.handlers.cardAction as (event: unknown) => Promise<unknown>)({
      chatId: 'chat-1',
      messageId: 'status-message',
      operator: { openId: 'user-1' },
      action: { value: { cmd: 'status-refresh', scope: 'chat-1' } },
      raw: {},
    });

    expect(response).toMatchObject({
      toast: { type: 'success', content: '状态已刷新', i18n: { zh_cn: '状态已刷新', en_us: 'Status refreshed' } },
      card: { type: 'raw', data: { schema: '2.0' } },
    });
    expect(JSON.stringify(response)).toContain('上下文已用 40%');
    expect(fake.updatedCards).toEqual([]);
    expect(fake.sent).toHaveLength(0);
  });

  it('resolves a permission request from its approval card', async () => {
    const fake = makeChannel();
    const approvals = new ApprovalRegistry();
    const outcome = approvals.register('chat-1:member:user-1', {
      id: 'approval-1',
      sessionId: 'session-1',
      toolName: 'write_file',
      reason: 'write outside the workspace',
      options: [],
    });

    await startChannel({
      appId: 'cli_test',
      appSecret: 'secret',
      tenant: 'feishu',
      agents: hubOf(),
      sessions: new SessionStore(':memory:'),
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(),
      defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(),
      roleStore: new RoleStore(':memory:'),
      archiver: {
        archive: vi.fn(),
        list: vi.fn().mockResolvedValue([]),
        prune: vi.fn().mockResolvedValue(0),
      } as never,
      defaultRetention: 40,
      archiveMax: 50,
      archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: await openAccess(),
      pending: {
        push: vi.fn(),
        size: vi.fn().mockReturnValue(0),
        isFlushing: vi.fn().mockReturnValue(false),
      } as never,
      approvals,
      defaultWorkspace: '/tmp/project',
      createChannel: fake.createChannel,
    });

    const response = await (fake.handlers.cardAction as (event: unknown) => Promise<unknown>)({
      chatId: 'chat-1',
      messageId: 'approval-card-message',
      operator: { openId: 'user-1' },
      action: {
        value: {
          cmd: 'approve',
          id: 'approval-1',
          outcome: 'allow',
          scope: 'chat-1:member:user-1',
        },
      },
      raw: { message: { thread_id: 'thread-1' } },
    });

    await expect(outcome).resolves.toBe('allowed-once');
    expect(response).toEqual({
      toast: { type: 'success', content: '已允许', i18n: { zh_cn: '已允许', en_us: 'Allowed' } },
    });
  });

  it('records submitted question answers and allows the rest of a turn', async () => {
    const fake = makeChannel();
    const questions = new QuestionRegistry();
    const approvals = new ApprovalRegistry();
    const pendingQuestion = questions.register('chat-1:member:user-1', {
      question: 'Deploy now?',
      kind: 'single',
      options: ['Yes', 'No'],
    });

    await startChannel({
      appId: 'cli_test',
      appSecret: 'secret',
      tenant: 'feishu',
      agents: hubOf(),
      sessions: new SessionStore(':memory:'),
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(),
      defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(),
      roleStore: new RoleStore(':memory:'),
      archiver: {
        archive: vi.fn(),
        list: vi.fn().mockResolvedValue([]),
        prune: vi.fn().mockResolvedValue(0),
      } as never,
      defaultRetention: 40,
      archiveMax: 50,
      archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: await openAccess(),
      pending: {
        push: vi.fn(),
        size: vi.fn().mockReturnValue(0),
        isFlushing: vi.fn().mockReturnValue(false),
      } as never,
      questions,
      approvals,
      defaultWorkspace: '/tmp/project',
      createChannel: fake.createChannel,
    });

    const response = await (fake.handlers.cardAction as (event: unknown) => Promise<unknown>)({
      chatId: 'chat-1',
      messageId: 'question-card-message',
      operator: { openId: 'user-1' },
      action: {
        value: {
          cmd: 'question-submit',
          id: pendingQuestion.id,
          scope: 'chat-1:member:user-1',
        },
        formValue: { answer: 'Yes' },
      },
    });

    await expect(pendingQuestion.promise).resolves.toBe('Yes');
    expect(response).toEqual({
      toast: { type: 'success', content: '回答已提交', i18n: { zh_cn: '回答已提交', en_us: 'Answer submitted' } },
    });
    const ask = (id: string, owner: string) => approvals.register('chat-1', { id, sessionId: 's', toolName: 'bash', reason: undefined, options: [] }, owner);
    const [first, second, elsewhere] = [ask('a', 'run-1'), ask('b', 'run-1'), ask('c', 'run-2')];
    const allowTurn = () => (fake.handlers.cardAction as (event: unknown) => Promise<unknown>)({
      chatId: 'chat-1', messageId: 'approval-card', operator: { openId: 'user-1' },
      action: { value: { cmd: 'approve', id: 'a', outcome: 'allow-turn', scope: 'chat-1' } },
    });
    expect(await allowTurn()).toMatchObject({ toast: { type: 'success', content: '已允许，这轮不再问' } });
    await expect(Promise.all([first, second])).resolves.toEqual(['allowed-once', 'allowed-once']);
    expect(approvals.allowsRest('chat-1', 'run-1')).toBe(true);
    expect(approvals.pendingCount('chat-1', 'run-2')).toBe(1);
    expect(approvals.allowsRest('chat-1', 'run-2')).toBe(false);
    expect(await allowTurn()).toMatchObject({ toast: { type: 'error' } });
    approvals.settleAll('chat-1', 'cancelled');
    await expect(elsewhere).resolves.toBe('cancelled');
  });

  it('uses a non-mention text reply to the exact topic question card as its answer', async () => {
    const fake = makeChannel();
    const questions = new QuestionRegistry();
    const pendingQuestion = questions.register('chat-1:thread-1', {
      question: 'Which approach?',
      kind: 'single',
      options: ['A', 'B'],
    });
    questions.bindMessage('chat-1:thread-1', pendingQuestion.id, 'question-card-message');
    const pending = {
      push: vi.fn(),
      size: vi.fn().mockReturnValue(0),
      isFlushing: vi.fn().mockReturnValue(false),
    };

    await startChannel({
      appId: 'cli_test', appSecret: 'secret', tenant: 'feishu', agents: hubOf(),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(), defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(), roleStore: new RoleStore(':memory:'),
      archiver: { archive: vi.fn(), list: vi.fn().mockResolvedValue([]), prune: vi.fn().mockResolvedValue(0) } as never,
      defaultRetention: 40, archiveMax: 50, archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: await openAccess(),
      pending: pending as never, questions, defaultWorkspace: '/tmp/project',
      createChannel: fake.createChannel,
    });

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(message({
      messageId: 'wrong-thread-reply', chatId: 'chat-1', chatType: 'group', chatMode: 'topic',
      threadId: 'thread-2', senderId: 'user-1', content: 'wrong thread', rawContentType: 'text',
      replyToMessageId: 'question-card-message', mentionedBot: false,
    }));
    expect(questions.pendingCount('chat-1:thread-1')).toBe(1);
    expect(JSON.stringify(fake.sent.at(-1)?.input)).toContain('其他成员或其他话题');

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(message({
      messageId: 'image-reply', chatId: 'chat-1', chatType: 'group', chatMode: 'topic',
      threadId: 'thread-1', senderId: 'user-1', content: 'image-key', rawContentType: 'image',
      replyToMessageId: 'question-card-message', mentionedBot: false,
    }));
    expect(questions.pendingCount('chat-1:thread-1')).toBe(1);
    expect(JSON.stringify(fake.sent.at(-1)?.input)).toContain('非空文字');

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(message({
      messageId: 'answer-message', chatId: 'chat-1', chatType: 'group', chatMode: 'topic',
      threadId: 'thread-1', senderId: 'user-1', content: '  都不合适，换个思路  ',
      rawContentType: 'text', replyToMessageId: 'question-card-message', mentionedBot: false,
    }));

    await expect(pendingQuestion.promise).resolves.toBe('都不合适，换个思路');
    expect(pending.push).not.toHaveBeenCalled();
  });

  it('anchors a topic /ask card so a direct reply resumes the command', async () => {
    const fake = makeChannel();
    const questions = new QuestionRegistry();
    const pending = {
      push: vi.fn(), size: vi.fn().mockReturnValue(0),
      isFlushing: vi.fn().mockReturnValue(false),
    };

    await startChannel({
      appId: 'cli_test', appSecret: 'secret', tenant: 'feishu', agents: hubOf(),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(), defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(), roleStore: new RoleStore(':memory:'),
      archiver: { archive: vi.fn(), list: vi.fn().mockResolvedValue([]), prune: vi.fn().mockResolvedValue(0) } as never,
      defaultRetention: 40, archiveMax: 50, archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: await openAccess(),
      pending: pending as never, questions, defaultWorkspace: '/tmp/project',
      createChannel: fake.createChannel,
    });

    const command = (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(message({
      messageId: 'ask-command', chatId: 'chat-1', chatType: 'group', chatMode: 'topic',
      threadId: 'thread-1', senderId: 'user-1', content: '/ask Why?', mentionedBot: true,
    }));
    await vi.waitFor(() => {
      expect(questions.pendingForMessage('sent-message-id')).toBeDefined();
    });
    expect(fake.sent[0]?.options).toEqual(expect.objectContaining({
      replyTo: 'ask-command',
      replyInThread: true,
    }));

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(message({
      messageId: 'ask-answer', chatId: 'chat-1', chatType: 'group', chatMode: 'topic',
      threadId: 'thread-1', senderId: 'user-1', content: 'Because',
      replyToMessageId: 'sent-message-id', mentionedBot: false,
    }));
    await command;

    expect(pending.push).not.toHaveBeenCalled();
    expect(fake.sent.some((item) => JSON.stringify(item.input).includes('已记录你的回答'))).toBe(true);
  });

  it('keeps member question replies owner-only after isolation switches', async () => {
    const fake = makeChannel();
    const questions = new QuestionRegistry();
    const pendingQuestion = questions.register('chat-1:member:user-1', {
      question: 'Add detail?', kind: 'multi', options: ['A', 'B'],
    });
    questions.bindMessage('chat-1:member:user-1', pendingQuestion.id, 'member-question-card');
    const pending = {
      push: vi.fn(), size: vi.fn().mockReturnValue(0),
      isFlushing: vi.fn().mockReturnValue(false),
    };

    await startChannel({
      appId: 'cli_test', appSecret: 'secret', tenant: 'feishu', agents: hubOf(),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(), defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(), roleStore: new RoleStore(':memory:'),
      isolationStore: { get: () => 'group', set: vi.fn() } as never,
      archiver: { archive: vi.fn(), list: vi.fn().mockResolvedValue([]), prune: vi.fn().mockResolvedValue(0) } as never,
      defaultRetention: 40, archiveMax: 50, archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: await openAccess(),
      pending: pending as never, questions, defaultWorkspace: '/tmp/project',
      createChannel: fake.createChannel,
    });

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(message({
      messageId: 'missing-operator-answer', chatId: 'chat-1', chatType: 'group', chatMode: 'group',
      senderId: '', content: 'anonymous answer', replyToMessageId: 'member-question-card',
    }));
    expect(questions.pendingCount('chat-1:member:user-1')).toBe(1);

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(message({
      messageId: 'foreign-answer', chatId: 'chat-1', chatType: 'group', chatMode: 'group',
      senderId: 'user-2', content: 'I will answer for them',
      replyToMessageId: 'member-question-card',
    }));
    expect(questions.pendingCount('chat-1:member:user-1')).toBe(1);
    expect(pending.push).not.toHaveBeenCalled();

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(message({
      messageId: 'owner-answer', chatId: 'chat-1', chatType: 'group', chatMode: 'group',
      senderId: 'user-1', content: 'Use C instead', replyToMessageId: 'member-question-card',
    }));
    await expect(pendingQuestion.promise).resolves.toBe('Use C instead');
    expect(pending.push).not.toHaveBeenCalled();
  });

  it('routes slash commands to the command channel and queues ordinary messages', async () => {
    const fake = makeChannel();
    const sessions = new SessionStore(':memory:');
    const workspaces = new WorkspaceStore(':memory:');
    const activeRuns = new ActiveRuns();
    const pending = {
      push: vi.fn(),
      size: vi.fn().mockReturnValue(0),
      isFlushing: vi.fn().mockReturnValue(false),
    };
    let isolationMode: 'group' | 'topic' | 'member' = 'topic';
    const isolationStore = {
      get: () => isolationMode,
      set: (_chatId: string, mode: 'group' | 'topic' | 'member') => { isolationMode = mode; },
    };

    await startChannel({
      appId: 'cli_test',
      appSecret: 'secret',
      tenant: 'feishu',
      agents: hubOf(),
      sessions,
      workspaces,
      activeRuns,
      runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(),
      defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(),
      roleStore: new RoleStore(':memory:'),
      isolationStore: isolationStore as never,
      archiver: {
        archive: vi.fn(),
        list: vi.fn().mockResolvedValue([]),
        prune: vi.fn().mockResolvedValue(0),
      } as never,
      defaultRetention: 40,
      archiveMax: 50,
      archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: await openAccess(),
      pending: pending as never,
      defaultWorkspace: '/tmp/project',
      createChannel: fake.createChannel,
    });

    expect(fake.createOptions?.resolveChatMode).toBe(true);
    expect((fake.createOptions?.policy as { requireMention?: boolean })?.requireMention).toBe(false);
    // Issue #108: the channel liveness watchdog must be enabled by default so a
    // half-open WebSocket (TCP ESTABLISHED but Feishu not delivering) is
    // detected and force-reconnected.
    expect((fake.createOptions?.wsConfig as { pingTimeout?: number })?.pingTimeout).toBe(30);
    expect((fake.createOptions?.keepalive as { enabled?: boolean })?.enabled).toBe(true);
    expect(typeof (fake.createOptions?.keepalive as { onUnrecoverable?: unknown })?.onUnrecoverable).toBe('function');

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(
      message({ content: '/status' }),
    );
    expect(fake.sent.length).toBe(1);
    expect(pending.push).not.toHaveBeenCalled();

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(
      message({ content: 'build this feature' }),
    );
    expect(pending.push).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      content: 'build this feature',
      workspaceCwd: '/tmp/project',
    }));

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(message({
      messageId: 'unmentioned-group',
      chatType: 'group',
      chatMode: 'group',
      content: 'do not process me',
      mentionedBot: false,
    }));
    expect(pending.push).toHaveBeenCalledTimes(1);

    isolationMode = 'member';
    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(
      message({
        messageId: 'msg-member',
        chatType: 'group',
        chatMode: 'group',
        senderId: 'user-2',
        content: 'private workbench',
        mentionedBot: true,
      }),
    );
    expect(pending.push).toHaveBeenCalledWith(
      'chat-1:member:user-2',
      expect.objectContaining({ content: 'private workbench', workspaceCwd: '/tmp/project' }),
    );
  });

  it('interrupts the card run scope after isolation mode switches', async () => {
    const fake = makeChannel();
    const sessions = new SessionStore(':memory:');
    const workspaces = new WorkspaceStore(':memory:');
    const activeRuns = new ActiveRuns();
    const interrupt = vi.spyOn(activeRuns, 'interrupt').mockResolvedValue(1);
    const interruptRun = vi.spyOn(activeRuns, 'interruptRun').mockResolvedValue(true);
    const approvals = new ApprovalRegistry();
    const questions = new QuestionRegistry();
    approvals.register('chat-1:member:user-1', {
      id: 'member-approval',
      sessionId: 'session-1',
      toolName: 'write_file',
      reason: undefined,
      options: [],
    });
    const memberQuestion = questions.register('chat-1:member:user-1', {
      question: 'Proceed?',
      kind: 'text',
    });
    const pending = {
      push: vi.fn(),
      size: vi.fn().mockReturnValue(0),
      isFlushing: vi.fn().mockReturnValue(false),
    };

    await startChannel({
      appId: 'cli_test',
      appSecret: 'secret',
      tenant: 'feishu',
      agents: hubOf(),
      sessions,
      workspaces,
      activeRuns,
      runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(),
      defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(),
      roleStore: new RoleStore(':memory:'),
      approvals,
      questions,
      archiver: {
        archive: vi.fn(),
        list: vi.fn().mockResolvedValue([]),
        prune: vi.fn().mockResolvedValue(0),
      } as never,
      defaultRetention: 40,
      archiveMax: 50,
      archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: await openAccess(),
      pending: pending as never,
      defaultWorkspace: '/tmp/project',
      createChannel: fake.createChannel,
    });

    await (fake.handlers.cardAction as (event: {
      chatId: string;
      action: { value: unknown };
      raw: { message?: { thread_id?: string } };
      operator?: { openId: string };
    }) => Promise<void>)({
      chatId: 'chat-1',
      action: { value: { cmd: 'stop', scope: 'chat-1:member:user-1', runId: 'run-card' } },
      raw: { message: { thread_id: 'thread-9' } },
      operator: { openId: 'user-1' },
    });

    expect(interruptRun).toHaveBeenCalledWith('chat-1:member:user-1', 'run-card');
    expect(interrupt).not.toHaveBeenCalled();

    interrupt.mockClear();
    for (const value of [
      { cmd: 'stop', scope: 'chat-1:member:user-1' },
      {
        cmd: 'status-refresh',
        scope: 'chat-1:member:user-1',
        isolation: 'member',
      },
      {
        cmd: 'approve',
        id: 'member-approval',
        outcome: 'allow',
        scope: 'chat-1:member:user-1',
      },
      {
        cmd: 'question-submit',
        id: memberQuestion.id,
        scope: 'chat-1:member:user-1',
      },
    ]) {
      const rejected = await (fake.handlers.cardAction as (event: unknown) => Promise<unknown>)({
        chatId: 'chat-1',
        action: { value, formValue: { answer: 'yes' } },
        raw: { message: { thread_id: 'thread-9' } },
        operator: { openId: 'user-2' },
      });
      expect(rejected).toEqual({
        toast: { type: 'error', content: '不能操作其他成员的隔离会话', i18n: { zh_cn: '不能操作其他成员的隔离会话', en_us: 'You cannot operate another member’s isolated session' } },
      });
    }
    expect(interrupt).not.toHaveBeenCalled();
    expect(approvals.pendingCount('chat-1:member:user-1')).toBe(1);
    expect(questions.pendingCount('chat-1:member:user-1')).toBe(1);

    const missingOperator = await (fake.handlers.cardAction as (event: unknown) => Promise<unknown>)({
      chatId: 'chat-1',
      action: { value: { cmd: 'stop', scope: 'chat-1:member:user-1' } },
      raw: { message: { thread_id: 'thread-9' } },
    });
    expect(missingOperator).toEqual({
      toast: { type: 'error', content: '不能操作其他成员的隔离会话', i18n: { zh_cn: '不能操作其他成员的隔离会话', en_us: 'You cannot operate another member’s isolated session' } },
    });
    expect(interrupt).not.toHaveBeenCalled();
  });

  it('acknowledges the queue position when the scope is already busy', async () => {
    const fake = makeChannel();
    const sessions = new SessionStore(':memory:');
    const workspaces = new WorkspaceStore(':memory:');
    const activeRuns = new ActiveRuns();
    const pending = {
      push: vi.fn(),
      size: vi.fn().mockReturnValue(2),
      isFlushing: vi.fn().mockReturnValue(true),
    };

    await startChannel({
      appId: 'cli_test',
      appSecret: 'secret',
      tenant: 'feishu',
      agents: hubOf(),
      sessions,
      workspaces,
      activeRuns,
      runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(),
      defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(),
      roleStore: new RoleStore(':memory:'),
      archiver: {
        archive: vi.fn(),
        list: vi.fn().mockResolvedValue([]),
        prune: vi.fn().mockResolvedValue(0),
      } as never,
      defaultRetention: 40,
      archiveMax: 50,
      archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: await openAccess(),
      pending: pending as never,
      defaultWorkspace: '/tmp/project',
      createChannel: fake.createChannel,
    });

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(
      message({ messageId: 'm2', content: 'another task' }),
    );
    const ack = fake.sent.at(-1);
    expect(JSON.stringify(ack?.input)).toContain('已排队');
    expect(ack?.options).toEqual({ replyTo: 'm2' });
    expect(pending.push).toHaveBeenCalledWith(
      'chat-1',
      expect.objectContaining({ content: 'another task' }),
    );
  });

  it('needs no mention in a project group, unless the message names somebody else', async () => {
    const fake = makeChannel();
    const pending = { push: vi.fn(), size: vi.fn().mockReturnValue(0), isFlushing: vi.fn().mockReturnValue(false) };
    const workspaces = new WorkspaceStore(':memory:');
    workspaces.bindProject({ chatId: 'oc-project', name: 'shop', cwd: '/work/shop', members: ['ou-1'], lastOpened: 1 });
    const start = async (groupNoAt: boolean) => {
      await startChannel({
        appId: 'cli_test',
        appSecret: 'secret',
        tenant: 'feishu',
        agents: hubOf(),
        sessions: new SessionStore(':memory:'),
        workspaces,
        activeRuns: new ActiveRuns(),
        runPolicies: new RunPolicyStore(),
        concurrencyStore: new ConcurrencyStore(),
        defaultScopeConcurrency: 2,
        retentionStore: new RetentionStore(),
        roleStore: new RoleStore(':memory:'),
        archiver: {
          archive: vi.fn(),
          list: vi.fn().mockResolvedValue([]),
          prune: vi.fn().mockResolvedValue(0),
        } as never,
        defaultRetention: 40,
        archiveMax: 50,
        archiveMaxAgeDays: 90,
        defaultRunTimeoutMs: 300_000,
        resolveDefaultModel: async () => 'alpha/fast',
        accessManager: {
          subscribe: vi.fn(),
          snapshot: () => ({
            allowedUsers: ['ou-allowed'],
            allowedChats: [],
            admins: [],
          }),
        } as never,
        pending: pending as never,
        defaultWorkspace: '/tmp/project',
        groupNoAt,
        createChannel: fake.createChannel,
      });
      return async (overrides: Partial<NormalizedMessage>): Promise<boolean> => {
        pending.push.mockClear();
        await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(message({
          chatId: 'oc-project', chatType: 'group', chatMode: 'group', senderId: 'ou-guest', senderType: 'user', ...overrides,
        }));
        return pending.push.mock.calls.length === 1;
      };
    };
    const heard = await start(false);
    expect(await heard({})).toBe(true);
    expect(pending.push.mock.calls[0]![1].workspaceCwd).toBe('/work/shop');
    expect(await heard({ threadId: 'omt-1' })).toBe(true);
    expect(pending.push.mock.calls[0]).toEqual(['oc-project:omt-1', expect.objectContaining({ workspaceCwd: '/work/shop' })]);
    expect(await heard({ mentions: [{ key: '@_user_1', openId: 'ou-2' }] })).toBe(false);
    expect(await heard({ mentionAll: true })).toBe(false);
    expect(await heard({ mentions: [{ key: '@_user_1', openId: 'ou-bot' }], mentionedBot: true })).toBe(true);
    expect(await heard({ chatId: 'oc-other', senderId: 'ou-allowed' })).toBe(false);

    const heardEverywhere = await start(true);
    expect(await heardEverywhere({ chatId: 'oc-other', senderId: 'ou-allowed' })).toBe(true);
    expect(await heardEverywhere({ chatId: 'oc-other' })).toBe(false);
  });

  it('turns a model card into the next one and switches the model', async () => {
    const fake = makeChannel();
    const sessions = new SessionStore(':memory:');
    const workspaces = new WorkspaceStore(':memory:');
    const activeRuns = new ActiveRuns();
    const pending = {
      push: vi.fn(),
      size: vi.fn().mockReturnValue(0),
      isFlushing: vi.fn().mockReturnValue(false),
    };
    const configStore = new ConfigStore(':memory:');
    await configStore.load();
    await configStore.saveProfile('default', {
      tenant: 'feishu',
      appId: 'cli_test',
      appSecret: 'secret',
      access: { allowedUsers: ['ou_admin'], allowedChats: [], admins: ['ou_admin'] },
    });

    await startChannel({
      appId: 'cli_test',
      appSecret: 'secret',
      tenant: 'feishu',
      agents: hubOf(),
      sessions,
      workspaces,
      activeRuns,
      runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(),
      defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(),
      roleStore: new RoleStore(':memory:'),
      archiver: {
        archive: vi.fn(),
        list: vi.fn().mockResolvedValue([]),
        prune: vi.fn().mockResolvedValue(0),
      } as never,
      defaultRetention: 40,
      archiveMax: 50,
      archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: new AccessManager(configStore, 'default'),
      pending: pending as never,
      defaultWorkspace: '/tmp/project',
      createChannel: fake.createChannel,
    });

    const tap = (value: object, extra: object = {}) => (fake.handlers.cardAction as (event: unknown) => Promise<unknown>)({
      chatId: 'chat-1', messageId: 'om_card', operator: { openId: 'ou_admin' }, action: { value, ...extra },
    });
    expect(JSON.stringify(await tap({ cmd: 'model', agent: 'test', action: 'find', purpose: 'default' }))).toContain('设默认模型');
    const switched = await tap({ cmd: 'model', agent: 'test', action: 'use' }, { option: 'gateway/model-a' });
    expect(switched).toMatchObject({ toast: { type: 'info' } });
    expect(JSON.stringify(switched)).toContain('"initial_option":"gateway/model-a"');
    // Cards of an earlier version have actions that no longer exist.
    expect(await tap({ cmd: 'wizard', flow: 'provider-add' })).toMatchObject({ toast: { type: 'error' } });
  });

  it('reports a failing command instead of forwarding it to the agent', async () => {
    const fake = makeChannel();
    const sessions = new SessionStore(':memory:');
    const workspaces = new WorkspaceStore(':memory:');
    const activeRuns = new ActiveRuns();
    const pending = {
      push: vi.fn(),
      size: vi.fn().mockReturnValue(0),
      isFlushing: vi.fn().mockReturnValue(false),
    };
    await startChannel({
      appId: 'cli_test',
      appSecret: 'secret',
      tenant: 'feishu',
      agents: hubOf(),
      sessions,
      workspaces,
      activeRuns,
      runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(),
      defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(),
      roleStore: new RoleStore(':memory:'),
      archiver: {
        archive: vi.fn(),
        list: vi.fn().mockResolvedValue([]),
        prune: vi.fn().mockResolvedValue(0),
      } as never,
      defaultRetention: 40,
      archiveMax: 50,
      archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => { throw new Error('the agent is gone'); },
      accessManager: await openAccess(),
      pending: pending as never,
      defaultWorkspace: '/tmp/project',
      createChannel: fake.createChannel,
    });

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(
      message({ messageId: 'm-bad', content: '/status' }),
    );
    const reply = fake.sent.at(-1);
    expect(JSON.stringify(reply?.input)).toContain('命令执行失败');
    expect(pending.push).not.toHaveBeenCalled();
  });

  it('persists an accepted message before enqueue and deduplicates replayed or near-identical events', async () => {
    const fake = makeChannel();
    const pending = {
      push: vi.fn(), size: vi.fn().mockReturnValue(0),
      isFlushing: vi.fn().mockReturnValue(false),
    };
    const jobs = new JobLedger(':memory:');
    await jobs.load();
    await startChannel({
      appId: 'cli_test', appSecret: 'secret', tenant: 'feishu', agents: hubOf(),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(), defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(), roleStore: new RoleStore(':memory:'),
      archiver: { archive: vi.fn(), list: vi.fn().mockResolvedValue([]), prune: vi.fn().mockResolvedValue(0) } as never,
      defaultRetention: 40, archiveMax: 50, archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: await openAccess(),
      pending: pending as never, jobs, defaultWorkspace: '/tmp/project',
      replyPolicies: { get: () => ({ mergeWindowMs: 0, maxBatchSize: 1, minIntervalMs: 0, dedupeWindowMs: 60_000 }) } as never,
      createChannel: fake.createChannel,
    });

    const handle = fake.handlers.message as (msg: NormalizedMessage) => Promise<void>;
    await handle(message({ messageId: 'durable-message', content: 'Please review the checkout failure and propose a safe fix.' }));
    await handle(message({ messageId: 'durable-message', content: 'Please review the checkout failure and propose a safe fix.' }));
    await handle(message({ messageId: 'near-duplicate', content: 'Please review the checkout failure, and propose a safe fix!' }));

    expect(jobs.queued()).toHaveLength(1);
    expect(jobs.queued()[0]?.message).toMatchObject({
      messageId: 'durable-message', scope: 'chat-1', workspaceCwd: '/tmp/project',
    });
    expect(pending.push).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(fake.sent.at(-1)?.input)).toContain('近似重复任务');
  });

  it('fails closed with a visible receipt when durable enqueue cannot be persisted', async () => {
    const fake = makeChannel();
    const pending = {
      push: vi.fn(), size: vi.fn().mockReturnValue(0),
      isFlushing: vi.fn().mockReturnValue(false),
    };
    await startChannel({
      appId: 'cli_test', appSecret: 'secret', tenant: 'feishu', agents: hubOf(),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), runPolicies: new RunPolicyStore(),
      concurrencyStore: new ConcurrencyStore(), defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(), roleStore: new RoleStore(':memory:'),
      archiver: { archive: vi.fn(), list: vi.fn().mockResolvedValue([]), prune: vi.fn().mockResolvedValue(0) } as never,
      defaultRetention: 40, archiveMax: 50, archiveMaxAgeDays: 90,
      defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast',
      accessManager: await openAccess(),
      pending: pending as never,
      jobs: { enqueue: vi.fn().mockRejectedValue(new Error('disk full')) } as never,
      defaultWorkspace: '/tmp/project', createChannel: fake.createChannel,
    });

    await (fake.handlers.message as (msg: NormalizedMessage) => Promise<void>)(
      message({ messageId: 'not-durable', content: 'must not run' }),
    );

    expect(pending.push).not.toHaveBeenCalled();
    expect(JSON.stringify(fake.sent.at(-1)?.input)).toContain('这条消息没有收下');
  });
});

describe('who may direct the computer from a chat', () => {
  type Click = (event: unknown) => Promise<{ toast?: { type: string; content: string } } | undefined>;
  type Say = (msg: NormalizedMessage) => Promise<void>;

  async function open(options: { consent?: GroupConsent; admins?: string[]; chats?: string[] } = {}) {
    const fake = makeChannel();
    fake.chatGet.mockResolvedValue({ data: { name: '周末小队', user_count: '4' } });
    const pending = { push: vi.fn(), size: vi.fn().mockReturnValue(0), isFlushing: vi.fn().mockReturnValue(false) };
    const accessManager = await openAccess();
    for (const admin of options.admins ?? ['ou_owner']) await accessManager.addAdmin(admin);
    for (const chat of options.chats ?? []) await accessManager.addChat(chat);
    const activeRuns = new ActiveRuns();
    const questions = new QuestionRegistry();
    const jellit = { pair: vi.fn(async () => undefined), paired: { person: 'ou_owner', chatId: 'oc_me', scope: 'oc_me', name: 'JellIt', host: 'relay.example' } };
    await startChannel({
      appId: 'cli_test', appSecret: 'secret', tenant: 'feishu', agents: hubOf(),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns, runPolicies: new RunPolicyStore(), concurrencyStore: new ConcurrencyStore(), defaultScopeConcurrency: 2,
      retentionStore: new RetentionStore(), roleStore: new RoleStore(':memory:'),
      archiver: { archive: vi.fn(), list: vi.fn().mockResolvedValue([]), prune: vi.fn().mockResolvedValue(0) } as never,
      defaultRetention: 40, archiveMax: 50, archiveMaxAgeDays: 90, defaultRunTimeoutMs: 300_000,
      resolveDefaultModel: async () => 'alpha/fast', accessManager, questions, jellit: jellit as never, eventFreshnessMs: 60_000,
      pending: pending as never, defaultWorkspace: '/tmp/project', createChannel: fake.createChannel,
      ...(options.consent ? { groupConsent: options.consent } : {}),
    });
    const say = (senderId: string, content: string, overrides: Partial<NormalizedMessage> = {}) => (fake.handlers.message as Say)(message({
      chatId: 'oc_team', chatType: 'group', chatMode: 'group', senderId, senderType: 'user', mentionedBot: true,
      content, messageId: `om-${content}`, createTime: Date.now(), ...overrides,
    }));
    const click = (openId: string, value: object, chatId = 'oc_team') => (fake.handlers.cardAction as Click)({ chatId, messageId: 'om-card', operator: { openId }, action: { value } });
    const worked = () => pending.push.mock.calls.map(([, { content }]) => (content as string));
    const shown = (chatId: string) => fake.sent.filter((entry) => entry.chatId === chatId).map(({ input }) => JSON.stringify(input));
    return { ...fake, accessManager, activeRuns, questions, jellit, say, click, worked, shown };
  }
  const freshConsent = (): GroupConsent => new GroupConsent(join(tmpdir(), `groups-${randomUUID()}.json`));
  const answer = (choice: string, group = 'oc_team') => ({ cmd: 'group-consent', group, choice });

  it('asks the owner once in private before a group may, and then goes on with what was said meanwhile', async () => {
    const consent = freshConsent();
    const t = await open({ consent });
    await t.say('ou_friend', 'one');
    await t.say('ou_friend', '/new', { messageId: 'om-two' });
    await t.say('ou_friend', 'three');
    expect(t.worked()).toEqual([]);
    expect(t.shown('ou_owner')).toHaveLength(1);
    expect(t.shown('ou_owner')[0]).toMatch(/周末小队.*群里 4 个人/u);
    expect(t.shown('oc_team')).toHaveLength(1);
    // The owner sees what waits, and that it became more.
    expect(t.shown('ou_owner')[0]).toMatch(/1 条在等[^]*one/u);
    expect(JSON.stringify(t.updatedCards.at(-1)!.card)).toMatch(/3 条在等[^]*one[^]*three/u);

    expect((await t.click('ou_friend', answer('this')))?.toast?.type).toBe('error');
    expect((await t.click('ou_friend', { cmd: 'stop', runId: 'r', scope: 'oc_team' }))?.toast?.content).toContain('主人');
    expect(consent.of('oc_team')).toBeUndefined();

    expect((await t.click('ou_owner', answer('this'), 'oc_owner'))?.toast?.type).toBe('success');
    await vi.waitFor(() => expect(t.worked()).toEqual(['one', 'three']));
    await t.say('ou_friend', 'four');
    expect(t.worked()).toEqual(['one', 'three', 'four']);
    expect(t.shown('ou_owner')).toHaveLength(1);

    // Another group is another question, and also after a restart the first is none.
    await t.say('ou_friend', 'elsewhere', { chatId: 'oc_other' });
    expect(t.shown('ou_owner')).toHaveLength(2);
    expect(t.worked()).not.toContain('elsewhere');
    const again = new GroupConsent((consent as unknown as { path: string }).path);
    await again.load();
    expect([again.of('oc_team'), again.of('oc_other')]).toEqual(['yes', undefined]);
  });

  it('asks the owner where they are when they write there themselves, and takes one answer for all groups', async () => {
    const t = await open({ consent: freshConsent() });
    await t.say('ou_owner', 'mine');
    await t.say('ou_friend', 'elsewhere', { chatId: 'oc_other' });
    expect(t.shown('oc_team')[0]).toContain('group-consent');
    await t.click('ou_owner', answer('all'));
    await vi.waitFor(() => expect(t.worked()).toEqual(['mine', 'elsewhere']));
    await t.say('ou_friend', 'third', { chatId: 'oc_third' });
    expect(t.worked()).toContain('third');
  });

  it('stays silent in a group the owner refused, until it is asked about again', async () => {
    const consent = freshConsent();
    const t = await open({ consent });
    await t.say('ou_friend', 'one');
    await t.click('ou_owner', answer('no'));
    await t.say('ou_friend', 'two');
    expect(t.worked()).toEqual([]);
    expect(t.shown('ou_owner')).toHaveLength(1);
    await consent.forget('oc_team');
    await t.say('ou_friend', 'three');
    expect(t.shown('ou_owner')).toHaveLength(2);
  });

  it('tells everybody who writes that it waits, and when no more fits', async () => {
    const t = await open({ consent: freshConsent() });
    for (let count = 0; count < 20; count += 1) await t.say(count % 2 ? 'ou_friend' : 'ou_other', `m${count}`);
    expect(t.shown('oc_team')).toHaveLength(2);
    for (const late of ['late', 'later']) await t.say('ou_friend', late);
    expect(t.shown('oc_team')).toHaveLength(3);
    expect(t.shown('oc_team')[2]).toContain('没有留下');
    await t.click('ou_owner', answer('this'));
    await vi.waitFor(() => expect(t.worked()).toHaveLength(20));
    expect(t.worked()).not.toContain('late');
  });

  it('keeps what waits across a restart, and says what it did not carry out after more than a day', async () => {
    const consent = freshConsent();
    const before = await open({ consent });
    await before.say('ou_friend', 'old');
    await before.say('ou_friend', 'older');
    for (const message of consent.waiting.oc_team!.held) message.createTime -= 25 * 3_600_000;
    await before.say('ou_other', 'new');
    await before.say('ou_other', 'newer');

    const again = new GroupConsent((consent as unknown as { path: string }).path);
    await again.load();
    const after = await open({ consent: again });
    await after.say('ou_friend', 'newest');
    expect(after.shown('ou_owner')).toEqual([]);
    expect(after.shown('oc_team')).toEqual([]);
    await after.click('ou_owner', answer('this'));
    await vi.waitFor(() => expect(after.worked()).toEqual(['new', 'newer', 'newest']));
    expect(after.shown('oc_team')).toHaveLength(1);
    expect(after.shown('oc_team')[0]).toMatch(/2 条等了超过一天/u);
  });

  it('asks the new owner at once, and starts nothing while there is none', async () => {
    const t = await open({ consent: freshConsent() });
    await t.say('ou_friend', 'one');
    await t.accessManager.removeUser('ou_owner');
    await t.say('ou_friend', 'two');
    expect(t.worked()).toEqual([]);
    await t.accessManager.addAdmin('ou_new');
    await vi.waitFor(() => expect(t.shown('ou_new')).toHaveLength(1));
    expect(t.shown('ou_new')[0]).toMatch(/2 条在等/u);
    expect((await t.click('ou_owner', answer('this')))?.toast?.type).toBe('error');
    await t.click('ou_new', answer('this'));
    await vi.waitFor(() => expect(t.worked()).toEqual(['one', 'two']));
  });

  it('goes on with what waits when the owner lists the group instead of pressing a button', async () => {
    const t = await open({ consent: freshConsent() });
    await t.say('ou_friend', 'one');
    await t.accessManager.addChat('oc_team');
    await vi.waitFor(() => expect(t.worked()).toEqual(['one']));
  });

  it('shuts one group again although all are allowed', async () => {
    const consent = freshConsent();
    const t = await open({ consent });
    await consent.decide('oc_other', 'all');
    await t.say('ou_friend', 'one');
    await consent.forget('oc_team');
    await t.say('ou_friend', 'two');
    expect(t.worked()).toEqual(['one']);
    expect(t.shown('ou_owner')).toEqual([]);
  });

  it('asks about no group where an allowlist decides, and none while nobody could answer', async () => {
    const consent = freshConsent();
    const listed = await open({ consent, chats: ['oc_team'] });
    await listed.say('ou_friend', 'one');
    await listed.say('ou_friend', 'two', { chatId: 'oc_other' });
    expect(listed.worked()).toEqual(['one']);
    expect(listed.shown('ou_owner')).toEqual([]);
    const ownerless = await open({ consent: freshConsent(), admins: [] });
    await ownerless.say('ou_friend', 'one');
    expect(ownerless.worked()).toEqual(['one']);
  });

  it('asks as soon as it is added to a group, and greets it once it may', async () => {
    const t = await open({ consent: freshConsent() });
    (t.handlers.botAdded as (event: unknown) => void)({ chatId: 'oc_team', operator: { openId: 'ou_friend' } });
    await vi.waitFor(() => expect(t.shown('ou_owner')).toHaveLength(1));
    expect(t.shown('oc_team')).toEqual([]);
    await t.click('ou_owner', answer('this'));
    await vi.waitFor(() => expect(t.shown('oc_team')).toHaveLength(1));
  });

  it('lets nobody press a button for another chat or another member', async () => {
    const t = await open();
    const stop = vi.fn(async () => undefined);
    for (const scope of ['oc_team', 'oc_team:member:ou_a', 'oc_teammate', 'oc_other']) t.activeRuns.set(scope, { runId: 'r', workspaceCwd: '/x', stop });
    for (const [person, scope] of [['ou_b', 'oc_team:member:ou_a'], ['ou_a', 'oc_teammate'], ['ou_a', 'oc_other']] as const) {
      expect((await t.click(person, { cmd: 'stop', runId: 'r', scope }))?.toast?.type).toBe('error');
    }
    expect(stop).not.toHaveBeenCalled();
    expect((await t.click('ou_a', { cmd: 'stop', runId: 'r', scope: 'oc_team:member:ou_a' }))?.toast?.type).toBe('info');
    expect((await t.click('ou_b', { cmd: 'stop', runId: 'r', scope: 'oc_team' }))?.toast?.type).toBe('info');
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('pairs with JellIt also while a question waits, and does not take the text for an answer', async () => {
    const t = await open();
    const { id, promise } = t.questions.register('oc_me', { kind: 'text', question: 'Which one?' });
    t.questions.bindMessage('oc_me', id, 'om-question');
    const mine = { chatId: 'oc_me', chatType: 'p2p', chatMode: 'p2p' } as const;
    const { code } = jellitSide();
    await t.say('ou_owner', code, mine);
    await t.say('ou_owner', code, { ...mine, replyToMessageId: 'om-question' });
    expect(t.jellit.pair).toHaveBeenCalledTimes(2);
    await t.say('ou_owner', 'the second', mine);
    expect(await promise).toBe('the second');
  });
});
