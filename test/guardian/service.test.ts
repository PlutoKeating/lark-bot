import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { providersStub } from '../fixtures/agent.js';
import type {
  LarkChannel,
  LarkChannelOptions,
  NormalizedMessage,
  SendOptions,
} from '@larksuite/channel';
import type {
  AgentAdapter,
  AgentAvailability,
  AgentDefinition,
  AgentSafeMode,
  AgentEvent,
  AgentRun,
  AgentRunOptions,
} from '../../src/adapters/types.js';
import { AgentChoices } from '../../src/agents/choices.js';
import { resolveAppPaths } from '../../src/config/app-paths.js';
import { ConfigStore } from '../../src/config/profile-store.js';
import { startHeartbeat } from '../../src/guardian/heartbeat.js';
import {
  GuardianService,
  type GuardianServiceOptions,
} from '../../src/guardian/service.js';
import {
  newGuardianState,
  saveGuardianState,
  type GuardianState,
} from '../../src/guardian/state.js';

const tempDirs: string[] = [];
const services: GuardianService[] = [];

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.stop()));
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  vi.restoreAllMocks();
});

type Handlers = Record<string, (...args: never[]) => unknown>;

function makeChannel() {
  const handlers: Handlers = {};
  const sent: Array<{ chatId: string; input: unknown; options: SendOptions | undefined }> = [];
  const patched: Array<{ messageId: string; card: object }> = [];
  let createOptions: Record<string, unknown> | undefined;
  const channel = {
    on(next: Handlers) {
      Object.assign(handlers, next);
    },
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    send: vi.fn().mockImplementation(
      async (chatId: string, input: unknown, options?: SendOptions) => {
        sent.push({ chatId, input, options });
        return { messageId: 'sent-' + sent.length };
      },
    ),
    updateCard: vi.fn().mockImplementation(async (messageId: string, card: object) => {
      patched.push({ messageId, card });
    }),
  } as unknown as LarkChannel;
  return {
    channel,
    handlers,
    sent,
    patched,
    get createOptions() {
      return createOptions;
    },
    createChannel: (options?: LarkChannelOptions) => {
      createOptions = options as Record<string, unknown> | undefined;
      return channel;
    },
  };
}

const TOOL_CALL: AgentEvent[] = [
  { type: 'tool_use', id: 'call-1', name: 'read_file', input: { path: 'opencode.json' } },
  { type: 'tool_result', id: 'call-1', output: 'ok', isError: false },
];

/** The parts of an adapter that safe mode has no use for. */
const idleAgent: Omit<AgentAdapter, 'checkAvailability' | 'run'> = {
  newSessionId: () => 'new',
  canResume: () => true,
  toolCallSession: () => undefined,
  onFollowUp: () => {},
  refreshPermissions: async () => {},
  providers: providersStub(),
  selectModel: async () => false,
  dispose: async () => {},
};

function makeAdapter(prompts: string[], work: AgentEvent[] = []): AgentAdapter {
  const events: AgentEvent[] = [
    { type: 'system', sessionId: undefined, cwd: undefined, model: undefined },
    ...work,
    { type: 'text', delta: 'fake ' },
    { type: 'final_text', content: 'fake answer' },
    { type: 'done', sessionId: undefined, terminationReason: 'normal' },
  ];
  return {
    ...idleAgent,
    async checkAvailability(): Promise<AgentAvailability> {
      return { ok: true, error: undefined, version: 'test' };
    },
    run(options: AgentRunOptions): AgentRun {
      prompts.push(options.prompt);
      return {
        runId: options.runId,
        events: (async function* () {
          for (const event of events) yield event;
        })(),
        steer: async () => undefined,
        stop: async () => {},
        waitForExit: async () => true,
      };
    },
  };
}

/** An installed agent, by default one that has a safe mode of its own. */
function makeAgent(id: string, safe?: Partial<AgentSafeMode>, availability?: Partial<AgentAvailability>): AgentDefinition {
  return {
    id,
    name: `Agent ${id}`,
    homepage: `https://${id}.example`,
    create: () => ({
      ...makeAdapter([]),
      checkAvailability: async () => ({ ok: true, error: undefined, version: 'test', ...availability }),
    }),
    ...(safe === undefined ? {} : {
      safeMode: () => ({ start: async () => ({ adapter: makeAdapter([]) }), extensions: async () => [], ...safe }),
    }),
  };
}

function makeHangingAdapter(): {
  adapter: AgentAdapter;
  release: () => void;
  stopCalls: () => number;
} {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let stopCalls = 0;
  const adapter: AgentAdapter = {
    ...idleAgent,
    async checkAvailability(): Promise<AgentAvailability> {
      return { ok: true, error: undefined, version: 'test' };
    },
    run(options: AgentRunOptions): AgentRun {
      return {
        runId: options.runId,
        events: (async function* () {
          yield { type: 'system', sessionId: undefined, cwd: undefined, model: undefined };
          yield { type: 'tool_use', id: 'call-1', name: 'bash', input: { command: 'sleep 999' } };
          await gate;
          if (stopCalls > 0) {
            yield { type: 'done', sessionId: undefined, terminationReason: 'interrupted' };
            return;
          }
          yield { type: 'final_text', content: 'done' };
          yield { type: 'done', sessionId: undefined, terminationReason: 'normal' };
        })(),
        steer: async () => undefined,
        stop: async () => {
          stopCalls += 1;
          release();
        },
        waitForExit: async () => true,
      };
    },
  };
  return { adapter, release, stopCalls: () => stopCalls };
}

function message(overrides: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return {
    messageId: 'msg-1',
    chatId: 'chat-1',
    chatType: 'p2p',
    senderId: 'ou_admin',
    content: 'hello',
    rawContentType: 'text',
    resources: [],
    mentions: [],
    mentionAll: false,
    mentionedBot: false,
    createTime: Date.now(),
    ...overrides,
  };
}

async function makeHarness(
  overrides: {
    state?: Partial<GuardianState>;
    admins?: string[];
    allowedUsers?: string[];
    adapter?: AgentAdapter;
    agents?: readonly AgentDefinition[];
    defaultAgent?: string;
    safeTimeoutMs?: number;
    engineDeadMs?: number;
    relaunchReadyTimeoutMs?: number;
    findProcess?: (profile: string) => Promise<{ pid: number; cmdline: string } | undefined>;
    restartManagedServiceFn?: GuardianServiceOptions['restartManagedServiceFn'];
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'guardian-'));
  tempDirs.push(dir);
  const configFile = join(dir, 'config.json');
  const stateFile = join(dir, 'guardian.json');
  const heartbeatFile = join(dir, 'heartbeat.json');
  const prompts: string[] = [];

  const store = new ConfigStore(configFile);
  await store.load();
  await store.saveProfile('work', {
    tenant: 'feishu',
    appId: 'cli_test',
    appSecret: 'secret',
    workspace: join(dir, 'workspace'),
    access: {
      allowedUsers: overrides.allowedUsers ?? ['ou_admin'],
      allowedChats: [],
      admins: overrides.admins ?? ['ou_admin'],
    },
  });
  if (overrides.defaultAgent) {
    const choices = new AgentChoices(resolveAppPaths(dir).profilePath('work', 'agents.json'));
    await choices.load();
    await choices.setDefaultAgent(overrides.defaultAgent);
  }
  const state = newGuardianState('work');
  Object.assign(state, overrides.state ?? {});
  await saveGuardianState(stateFile, state);

  const channelMock = makeChannel();
  const adapter = overrides.adapter ?? makeAdapter(prompts);
  const startSafe = vi.fn(async () => ({ adapter }));
  const spawnDetachedFn = vi.fn().mockReturnValue({ pid: 777 });
  const saved: GuardianState[] = [];
  const saveState = vi.fn().mockImplementation(async (next: GuardianState) => {
    saved.push({ ...next });
  });

  const service = new GuardianService({
    stateFile,
    configFile,
    heartbeatFile,
    paths: resolveAppPaths(dir),
    cliEntry: '/fake/cli.js',
    profile: 'work',
    agents: overrides.agents ?? [makeAgent('test', { start: startSafe })],
    pollMs: 10,
    staleMs: 60,
    engineDeadMs: overrides.engineDeadMs ?? 120_000,
    takeoverGracePolls: 1,
    sendDelayMs: 0,
    createChannel: channelMock.createChannel,
    findProcess: overrides.findProcess ?? (async () => undefined),
    spawnDetachedFn,
    restartManagedServiceFn: overrides.restartManagedServiceFn ?? (async () => ({
      installed: false,
      restarted: false,
      detail: 'not installed',
    })),
    saveState,
    ...(overrides.safeTimeoutMs === undefined
      ? {}
      : { safeTimeoutMs: overrides.safeTimeoutMs }),
    relaunchReadyTimeoutMs: overrides.relaunchReadyTimeoutMs ?? 50,
  });
  services.push(service);
  return {
    dir,
    stateFile,
    heartbeatFile,
    service,
    channel: channelMock.channel,
    handlers: channelMock.handlers,
    sent: channelMock.sent,
    patched: channelMock.patched,
    prompts,
    adapter,
    spawnDetachedFn,
    startSafe,
    saved,
  };
}

/** Process cards among the sent messages, oldest first. */
function cardsOf(harness: { sent: Array<{ input: unknown }> }): object[] {
  return harness.sent.flatMap(({ input }) => {
    const card = (input as { card?: object }).card;
    return card ? [card] : [];
  });
}

async function until(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('condition not met in time');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('GuardianService', () => {
  it('stays silent while the bot is up and records profileSeenUp', async () => {
    const harness = await makeHarness();
    const heartbeat = startHeartbeat(harness.heartbeatFile, 1, 20);
    try {
      await harness.service.start();
      await sleep(60);
      expect(harness.handlers.message).toBeUndefined();
      expect(harness.sent).toHaveLength(0);
      expect(harness.service.snapshot().profileSeenUp).toBe(true);
      expect(harness.service.snapshot().mode).toBe('standby');
    } finally {
      heartbeat.stop();
    }
  });

  it('does not take over the channel before the profile was ever seen up', async () => {
    const harness = await makeHarness();
    await harness.service.start();
    await sleep(80);
    expect(harness.sent).toHaveLength(0);
    expect(harness.service.snapshot().mode).toBe('standby');
    expect(harness.service.snapshot().profileSeenUp).toBe(false);
  });

  it('takes over after the bot goes down, then releases when it returns', async () => {
    // A short readiness window: the auto-relaunch does not come up, so the
    // guardian gives up and takes over the rescue channel.
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      relaunchReadyTimeoutMs: 50,
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    expect(harness.service.snapshot().mode).toBe('takeover');

    // The bot comes back: fresh heartbeat → channel released.
    const heartbeat = startHeartbeat(harness.heartbeatFile, 2, 20);
    try {
      await until(() => (harness.channel.disconnect as ReturnType<typeof vi.fn>).mock.calls.length > 0);
      expect(harness.service.snapshot().mode).toBe('standby');
    } finally {
      heartbeat.stop();
    }
  });

  it('listens to an administrator the bot learnt after the guardian started', async () => {
    const harness = await makeHarness({ admins: [], allowedUsers: [] });
    const heartbeat = startHeartbeat(harness.heartbeatFile, 1, 20);
    await harness.service.start();
    const store = new ConfigStore(join(harness.dir, 'config.json'));
    await store.load();
    await store.saveProfile('work', {
      tenant: 'feishu', appId: 'cli_test', appSecret: 'secret', workspace: join(harness.dir, 'workspace'),
      access: { allowedUsers: [], allowedChats: [], admins: ['ou_admin'] },
    });
    heartbeat.stop();
    await until(() => harness.service.snapshot().mode === 'takeover');
    await harness.handlers.message?.(message({ content: '/safemode status' }) as never);
    expect(harness.sent).toHaveLength(1);
  });

  it('leaves the channel alone once it was told to stop', async () => {
    let answer: (() => void) | undefined;
    const harness = await makeHarness({
      restartManagedServiceFn: async () => ({ installed: true, restarted: false, suppressed: true, detail: 'stopped' }),
    });
    const heartbeat = startHeartbeat(harness.heartbeatFile, 1, 20);
    const connected = harness.channel.connect as ReturnType<typeof vi.fn>;
    connected.mockImplementation(() => new Promise<void>((resolve) => { answer = resolve; }));
    await harness.service.start();
    heartbeat.stop();
    await until(() => answer !== undefined);
    const stopped = harness.service.stop();
    answer!();
    await stopped;
    expect(harness.channel.disconnect).toHaveBeenCalledTimes(connected.mock.calls.length);
  });

  it('auto-relaunches once and does not take over while the relaunch is pending', async () => {
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      relaunchReadyTimeoutMs: 50,
    });
    await harness.service.start();
    await until(() => harness.spawnDetachedFn.mock.calls.length > 0);
    expect(harness.service.snapshot().relaunchedPid).toBe(777);
    expect((harness.channel.connect as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);

    // The relaunch never comes up: after the readiness window the guardian
    // gives up, converges the state and takes over the rescue channel.
    await until(() => harness.service.snapshot().mode === 'takeover');
    expect(harness.service.snapshot().relaunchedPid).toBeUndefined();
    expect(harness.spawnDetachedFn.mock.calls.length).toBe(1);
  });

  it('restarts an installed normal-engine service without detached double-launch', async () => {
    const restartManagedServiceFn = vi.fn().mockResolvedValue({
      installed: true,
      restarted: true,
      detail: 'active',
    });
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      relaunchReadyTimeoutMs: 10_000,
      restartManagedServiceFn,
    });
    await harness.service.start();
    await until(() => restartManagedServiceFn.mock.calls.length > 0);
    expect(harness.spawnDetachedFn).not.toHaveBeenCalled();
    expect(harness.service.snapshot().relaunchedPid).toBeUndefined();
    expect((harness.channel.connect as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
  });

  it('honors an intentional service stop without detached relaunch', async () => {
    const restartManagedServiceFn = vi.fn().mockResolvedValue({
      installed: false,
      restarted: false,
      suppressed: true,
      detail: 'intentionally stopped',
    });
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      restartManagedServiceFn,
      relaunchReadyTimeoutMs: 20,
    });
    await harness.service.start();
    await until(() => restartManagedServiceFn.mock.calls.length > 0);
    expect(harness.spawnDetachedFn).not.toHaveBeenCalled();
    await until(() => harness.service.snapshot().mode === 'takeover');
  });

  it('marks the auto-relaunch ready and converges when the profile comes back', async () => {
    let calls = 0;
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      relaunchReadyTimeoutMs: 10_000,
      findProcess: async () => {
        calls += 1;
        // First tick: profile down (tick check + pre-spawn re-check both see
        // nothing, so the spawn happens). Afterwards it is up.
        return calls > 2 ? { pid: 777, cmdline: 'node cli.js start --profile work' } : undefined;
      },
    });
    await harness.service.start();
    await until(() => harness.spawnDetachedFn.mock.calls.length > 0);
    expect((harness.channel.connect as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);

    await until(() => harness.service.snapshot().relaunchedPid === undefined);
    expect(harness.service.snapshot().mode).toBe('standby');
    expect((harness.channel.connect as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
  });

  it('skips the auto-relaunch when a profile process appears right before the spawn', async () => {
    let calls = 0;
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      findProcess: async () => {
        calls += 1;
        return calls >= 2 ? { pid: 42, cmdline: 'node cli.js start --profile work' } : undefined;
      },
    });
    await harness.service.start();
    await sleep(80);
    expect(harness.spawnDetachedFn.mock.calls.length).toBe(0);
  });

  it('takes over when the engine never beat since the guardian started', async () => {
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      engineDeadMs: 150,
      findProcess: async () => ({ pid: 9, cmdline: 'node cli.js start --profile work' }),
    });
    await writeFile(harness.heartbeatFile, JSON.stringify({ pid: 8, startedAt: new Date(0).toISOString(), ts: 1 }));
    await harness.service.start();
    expect(harness.service.snapshot().mode).toBe('standby');
    await until(() => harness.service.snapshot().mode === 'takeover');
    expect(harness.service.snapshot().mode).toBe('takeover');
  });

  it('takes over when the engine is dead even though its process survives', async () => {
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      engineDeadMs: 150,
      findProcess: async () => ({ pid: 9, cmdline: 'node cli.js start --profile work' }),
    });
    const heartbeat = startHeartbeat(harness.heartbeatFile, 9, 20);
    try {
      await harness.service.start();
      await sleep(60);
      // Fresh heartbeat + live process: silent.
      expect(harness.service.snapshot().mode).toBe('standby');
      heartbeat.stop();
      // Heartbeat goes stale and stays stale past engineDeadMs: the engine is
      // dead despite the live process, so the guardian takes over.
      await until(() => harness.service.snapshot().mode === 'takeover');
      expect(harness.service.snapshot().mode).toBe('takeover');
    } finally {
      heartbeat.stop();
    }
  });

  it('enters safe mode, runs a restricted conversation and keeps transcript context', async () => {
    const harness = await makeHarness({ state: { profileSeenUp: true } });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);

    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    expect(harness.startSafe).toHaveBeenCalledTimes(1);
    expect(harness.service.snapshot().mode).toBe('safe');
    expect(harness.service.snapshot().safeAgent).toBe('Agent test');
    const enterReply = JSON.stringify(harness.sent.at(-1)?.input);
    expect(enterReply).toContain('安全模式已就绪');
    expect(enterReply).toContain('agent：Agent test');

    await harness.handlers.message?.(
      message({ messageId: 'm2', content: 'which plugin looks broken?' }) as never,
    );
    expect(harness.prompts[0]).toContain('which plugin looks broken?');
    // A quick answer without tool calls is a plain bubble and needs no card.
    expect(cardsOf(harness)).toEqual([]);
    expect(harness.sent).toContainEqual(
      expect.objectContaining({
        chatId: 'chat-1',
        input: { markdown: 'fake answer' },
        options: { replyTo: 'm2' },
      }),
    );

    await harness.handlers.message?.(
      message({ messageId: 'm3', content: 'disable it' }) as never,
    );
    expect(harness.prompts[1]).toContain('which plugin looks broken?');
    expect(harness.prompts[1]).toContain('fake answer');
    expect(harness.prompts[1]).toContain('disable it');
  });

  it('folds safe-mode tool calls into a process card above the answer', async () => {
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      adapter: makeAdapter([], TOOL_CALL),
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    const before = harness.sent.length;
    await harness.handlers.message?.(
      message({ messageId: 'm2', content: 'diagnose it' }) as never,
    );

    const [card, answer, ...rest] = harness.sent.slice(before);
    expect(JSON.stringify(card?.input)).toContain('read_file');
    expect(card?.options).toEqual({ replyTo: 'm2' });
    expect(answer).toEqual({
      chatId: 'chat-1',
      input: { markdown: 'fake answer' },
      options: { replyTo: 'm2' },
    });
    expect(rest).toEqual([]);
    const settled = harness.patched.at(-1);
    expect(settled?.messageId).toBe(`sent-${before + 1}`);
    expect(JSON.stringify(settled?.card)).toContain('✅ 1 步');
    expect(JSON.stringify(settled?.card)).not.toContain('fake answer');
    expect(JSON.stringify(settled?.card)).not.toContain('"cmd":"stop"');
  });

  it('resends a refused safe-mode answer as plain card text', async () => {
    const harness = await makeHarness({ state: { profileSeenUp: true } });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    const send = harness.channel.send as ReturnType<typeof vi.fn>;
    send.mockRejectedValueOnce(new Error('final reply rejected'));

    await harness.handlers.message?.(
      message({ messageId: 'm2', content: 'diagnose it' }) as never,
    );

    const resent = harness.sent.at(-1);
    expect(resent?.options).toEqual({ replyTo: 'm2' });
    expect(resent?.input).toMatchObject({
      card: { body: { elements: [{ text: { tag: 'plain_text', content: 'fake answer' } }] } },
    });
  });

  it('falls back to a process card without folding and still sends the answer', async () => {
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      adapter: makeAdapter([], TOOL_CALL),
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    const send = harness.channel.send as ReturnType<typeof vi.fn>;
    send.mockRejectedValueOnce(new Error('collapsible_panel unsupported'));

    await harness.handlers.message?.(
      message({ messageId: 'm2', content: 'diagnose it' }) as never,
    );

    expect(JSON.stringify(send.mock.calls.at(-3)?.[1])).toContain('collapsible_panel');
    expect(cardsOf(harness)).toHaveLength(1);
    expect(JSON.stringify(cardsOf(harness)[0])).toContain('read_file');
    expect(JSON.stringify(cardsOf(harness)[0])).not.toContain('collapsible_panel');
    expect(JSON.stringify(harness.patched.at(-1)?.card)).not.toContain('collapsible_panel');
    expect(harness.sent).toContainEqual(
      expect.objectContaining({ input: { markdown: 'fake answer' }, options: { replyTo: 'm2' } }),
    );
  });

  it('reports a failed safe task without leaking secrets and starts the next one fresh', async () => {
    const sessionIds: Array<string | undefined> = [];
    const adapter: AgentAdapter = {
      ...makeAdapter([]),
      run(options: AgentRunOptions): AgentRun {
        sessionIds.push(options.sessionId);
        return {
          runId: options.runId,
          events: (async function* () {
            yield { type: 'system', sessionId: 'broken-session', cwd: undefined, model: undefined };
            yield {
              type: 'error',
              message: 'session refused, api_key=sk-1234567890abcdef1234567890',
              terminationReason: 'failed',
            };
          })(),
          steer: async () => undefined,
          stop: async () => {},
          waitForExit: async () => true,
        };
      },
    };
    const harness = await makeHarness({ state: { profileSeenUp: true }, adapter });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    await harness.handlers.message?.(message({ messageId: 'm2', content: 'first' }) as never);
    const report = JSON.stringify(harness.sent.at(-1)?.input);
    expect(report).toContain('运行失败');
    expect(report).toContain('session refused');
    expect(report).not.toContain('sk-1234567890abcdef1234567890');

    // The agent refused the session before any work, so it must not be resumed.
    await harness.handlers.message?.(message({ messageId: 'm3', content: 'second' }) as never);
    expect(sessionIds).toEqual([undefined, undefined]);
  });

  it('rejects unauthorized senders silently', async () => {
    const harness = await makeHarness({ state: { profileSeenUp: true } });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    const before = harness.sent.length;
    await harness.handlers.message?.(
      message({ senderId: 'ou_attacker', content: '/safemode' }) as never,
    );
    expect(harness.sent.length).toBe(before);
  });

  it('exits safe mode by relaunching the full profile and releasing the channel', async () => {
    const harness = await makeHarness({ state: { profileSeenUp: true, mode: 'safe' } });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    expect(harness.service.snapshot().mode).toBe('safe');

    await harness.handlers.message?.(message({ content: '/safemode exit' }) as never);
    expect(harness.spawnDetachedFn).toHaveBeenCalledWith(process.execPath, [
      '/fake/cli.js',
      'start',
      '--profile',
      'work',
    ]);
    await until(() => (harness.channel.disconnect as ReturnType<typeof vi.fn>).mock.calls.length > 0);
    expect(harness.service.snapshot().mode).toBe('standby');
    expect(harness.service.snapshot().relaunchedPid).toBe(777);
  });

  it('stays in safe mode when an intentional service stop suppresses exit relaunch', async () => {
    const restartManagedServiceFn = vi.fn().mockResolvedValue({
      installed: false,
      restarted: false,
      suppressed: true,
      detail: 'intentionally stopped',
    });
    const harness = await makeHarness({
      state: { profileSeenUp: true, mode: 'safe' },
      restartManagedServiceFn,
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);

    await harness.handlers.message?.(message({ content: '/safemode exit' }) as never);

    expect(harness.service.snapshot().mode).toBe('safe');
    expect(harness.channel.disconnect).not.toHaveBeenCalled();
    expect(harness.spawnDetachedFn).not.toHaveBeenCalled();
    expect(harness.sent.at(-1)?.input).toEqual(expect.objectContaining({
      markdown: expect.stringContaining('service install'),
    }));
  });

  it('directs an installed but stopped service to start before safe-mode exit', async () => {
    const restartManagedServiceFn = vi.fn().mockResolvedValue({
      installed: true,
      restarted: false,
      suppressed: true,
      detail: 'intentionally stopped',
    });
    const harness = await makeHarness({
      state: { profileSeenUp: true, mode: 'safe' },
      restartManagedServiceFn,
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);

    await harness.handlers.message?.(message({ content: '/safemode exit' }) as never);

    expect(harness.service.snapshot().mode).toBe('safe');
    expect(harness.sent.at(-1)?.input).toEqual(expect.objectContaining({
      markdown: expect.stringContaining('service start'),
    }));
  });

  it('reports status through the control channel', async () => {
    const harness = await makeHarness({ state: { profileSeenUp: true } });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode status' }) as never);
    const text = JSON.stringify(harness.sent.at(-1)?.input);
    expect(text).toContain('takeover');
    expect(text).toContain('work');
  });

  it('says why no agent could start in safe mode', async () => {
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      agents: [
        makeAgent('one', { start: async () => { throw new Error('cannot resolve bundle, api_key=sk-1234567890abcdef1234567890'); } }),
        makeAgent('two', { start: async () => { throw new Error('port in use'); } }),
      ],
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    const text = JSON.stringify(harness.sent.at(-1)?.input);
    expect(text).toContain('就绪检查失败');
    expect(text).toContain('Agent one: cannot resolve bundle');
    expect(text).toContain('Agent two: port in use');
    expect(text).not.toContain('sk-1234567890abcdef1234567890');
    expect(harness.service.snapshot().mode).not.toBe('safe');
  });

  it('replies that a safe task is busy while another one is running', async () => {
    const hang = makeHangingAdapter();
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      adapter: hang.adapter,
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);

    const first = harness.handlers.message?.(
      message({ messageId: 'm2', content: 'first task' }) as never,
    );
    await until(() => harness.service.snapshot().safeRuns === 1);
    await harness.handlers.message?.(
      message({ messageId: 'm3', content: 'second task' }) as never,
    );
    expect(harness.sent.some(({ input, options }) =>
      options?.replyTo === 'm3' && JSON.stringify(input).includes('仍在处理中'))).toBe(true);
    hang.release();
    await first;
  });

  it('stops a silent safe task after the run timeout and says so', async () => {
    const hang = makeHangingAdapter();
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      adapter: hang.adapter,
      safeTimeoutMs: 60,
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    await harness.handlers.message?.(
      message({ messageId: 'm2', content: 'slow task' }) as never,
    );
    expect(JSON.stringify(harness.patched.at(-1)?.card)).toContain('长时间无响应，已停止');
    expect(JSON.stringify(harness.sent.at(-1)?.input)).toContain('没有任何进展，任务已停止');
    expect(hang.stopCalls()).toBeGreaterThan(0);
    expect(harness.service.snapshot().safeRuns).toBe(0);
  });

  it('keeps a safe task alive while events keep streaming past the timeout', async () => {
    let stopCalls = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const adapter: AgentAdapter = {
      ...idleAgent,
      async checkAvailability(): Promise<AgentAvailability> {
        return { ok: true, error: undefined, version: 'test' };
      },
      run(options: AgentRunOptions): AgentRun {
        return {
          runId: options.runId,
          events: (async function* () {
            // Stream activity for several timeout windows: the idle watchdog
            // must keep re-arming instead of killing an active task.
            const untilMs = Date.now() + 120;
            while (Date.now() < untilMs) {
              yield { type: 'text', delta: 'streaming…' };
              await new Promise((resolve) => setTimeout(resolve, 5));
            }
            await gate;
            yield { type: 'final_text', content: 'done' };
            yield { type: 'done', sessionId: undefined, terminationReason: 'normal' };
          })(),
          steer: async () => undefined,
          stop: async () => {
            stopCalls += 1;
            release();
          },
          waitForExit: async () => true,
        };
      },
    };
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      adapter,
      safeTimeoutMs: 40,
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    const task = harness.handlers.message?.(
      message({ messageId: 'm2', content: 'long task' }) as never,
    );
    await until(() => harness.service.snapshot().safeRuns === 1);

    // Still streaming well past several 40 ms timeout windows: the watchdog
    // must not have fired.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(stopCalls).toBe(0);
    expect(harness.service.snapshot().safeRuns).toBe(1);

    release();
    await task;
    expect(stopCalls).toBe(0);
    expect(harness.sent.at(-1)?.input).toEqual({ markdown: 'done' });
    expect(JSON.stringify(harness.sent)).not.toContain('任务已停止');
    expect(harness.service.snapshot().safeRuns).toBe(0);
  });

  it('stops a running safe task from the card stop button', async () => {
    const hang = makeHangingAdapter();
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      adapter: hang.adapter,
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    const first = harness.handlers.message?.(
      message({ messageId: 'm2', content: 'long task' }) as never,
    );
    await until(() => cardsOf(harness).length === 1);
    const button = JSON.stringify(cardsOf(harness)[0]).match(/"value":(\{"cmd":"stop"[^}]*\})/u)?.[1];
    expect(button).toBeDefined();
    await harness.handlers.cardAction?.({
      messageId: 'card-1',
      chatId: 'chat-1',
      operator: { openId: 'ou_admin' },
      action: { value: JSON.parse(button!), tag: 'button' },
    } as never);
    expect(hang.stopCalls()).toBe(1);
    await first;
    expect(JSON.stringify(harness.patched.at(-1)?.card)).toContain('⏹ 已停止');
  });

  it('interrupts the active safe task via /safemode stop', async () => {
    const hang = makeHangingAdapter();
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      adapter: hang.adapter,
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    const first = harness.handlers.message?.(
      message({ messageId: 'm2', content: 'long task' }) as never,
    );
    await until(() => cardsOf(harness).length === 1);
    await harness.handlers.message?.(
      message({ messageId: 'm3', content: '/safemode stop' }) as never,
    );
    expect(hang.stopCalls()).toBe(1);
    expect(harness.sent.some(({ input, options }) =>
      options?.replyTo === 'm3' && JSON.stringify(input).includes('已请求终止'))).toBe(true);
    await first;
    expect(JSON.stringify(harness.patched.at(-1)?.card)).toContain('⏹ 已停止');
  });

  it('starts the agent people work with first, and the next one when it cannot', async () => {
    const order: string[] = [];
    const agent = (id: string, works: boolean): AgentDefinition => makeAgent(id, {
      start: async () => {
        order.push(id);
        if (!works) throw new Error('broken');
        return { adapter: makeAdapter([]), note: { zh: '回退引擎', en: 'fallback engine' } };
      },
    });
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      agents: [agent('first', true), agent('usual', false)],
      defaultAgent: 'usual',
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    expect(order).toEqual(['usual', 'first']);
    expect(harness.service.snapshot().mode).toBe('safe');
    expect(harness.service.snapshot().safeAgent).toBe('Agent first');
    expect(JSON.stringify(harness.sent.at(-1)?.input)).toContain('Agent first（回退引擎）');
  });

  it('refuses to enter safe mode when no installed agent has one', async () => {
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      agents: [makeAgent('plain'), makeAgent('missing', {}, { ok: false })],
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    expect(harness.service.snapshot().mode).not.toBe('safe');
    expect(JSON.stringify(harness.sent.at(-1)?.input)).toContain('没有找到能进入安全模式的 agent');
  });

  it('starts the agent again when safe mode survived a guardian restart', async () => {
    const harness = await makeHarness({ state: { profileSeenUp: true, mode: 'safe' } });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    expect(harness.service.snapshot().mode).toBe('safe');
    expect(harness.service.snapshot().safeAgent).toBe('Agent test');
    expect(JSON.stringify(harness.sent.at(-1)?.input)).toContain('安全模式已就绪');
  });

  it('lists what each agent leaves out in safe mode', async () => {
    const harness = await makeHarness({
      state: { profileSeenUp: true },
      agents: [makeAgent('one', { extensions: async () => ['broken-plugin'] })],
    });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode plugins' }) as never);
    const text = JSON.stringify(harness.sent.at(-1)?.input);
    expect(text).toContain('Agent one');
    expect(text).toContain('broken-plugin');
  });

  it('asks on a card before the agent runs what needs approval, and only takes the answer of an administrator', async () => {
    const outcomes: string[] = [];
    const adapter: AgentAdapter = {
      ...makeAdapter([]),
      run: (options) => ({
        runId: options.runId,
        events: (async function* () {
          // Reading is part of finding out what broke; nobody is asked about it.
          outcomes.push((await options.onApprovalRequest!({ id: 'r0', toolName: 'read', reason: undefined, options: [], risk: 'low' } as never)).outcome);
          outcomes.push((await options.onApprovalRequest!({
            id: 'r1', toolName: 'shell', reason: undefined, toolInput: { command: 'rm broken' },
            options: [{ optionId: 'y', name: 'Yes', kind: 'allow_once' }], risk: 'high',
          } as never)).outcome);
          yield { type: 'final_text', content: 'repaired' };
          yield { type: 'done', sessionId: undefined, terminationReason: 'normal' };
        })(),
        steer: async () => undefined,
        stop: async () => {},
        waitForExit: async () => true,
      }),
    };
    const harness = await makeHarness({ state: { profileSeenUp: true }, adapter });
    await harness.service.start();
    await until(() => harness.handlers.message !== undefined);
    await harness.handlers.message?.(message({ content: '/safemode' }) as never);
    const task = harness.handlers.message?.(message({ messageId: 'm2', content: 'repair it' }) as never);
    await until(() => JSON.stringify(cardsOf(harness)).includes('rm broken'));
    const id = JSON.stringify(cardsOf(harness)).match(/approval-[0-9a-f]+/u)![0];
    const press = (openId: string) => harness.handlers.cardAction?.({
      messageId: 'card-1', chatId: 'chat-1', operator: { openId },
      action: { value: { cmd: 'approve', id, outcome: 'allow' }, tag: 'button' },
    } as never);
    await press('ou_stranger');
    await sleep(20);
    expect(outcomes).toEqual(['allowed-once']);
    await press('ou_admin');
    await task;
    expect(outcomes).toEqual(['allowed-once', 'allowed-once']);
    expect(harness.sent.at(-1)?.input).toEqual({ markdown: 'repaired' });
  });
});
