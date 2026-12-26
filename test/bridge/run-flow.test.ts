import { agentOf, agentStub } from '../fixtures/agent.js';
import { rm } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentAdapter,
  AgentEvent,
  AgentRun,
  AgentRunOptions,
} from '../../src/adapters/types.js';
import { taskOf } from '../../src/bot/running-tasks.js';
import { ActiveRuns } from '../../src/bot/active-runs.js';
import { PlanApprovalRegistry } from '../../src/bot/plan-approvals.js';
import { ApprovalRegistry } from '../../src/bot/approvals.js';
import type { PermissionPolicyStore } from '../../src/bot/permission-policy-store.js';
import { QuestionRegistry } from '../../src/bot/questions.js';
import {
  IdleWatchdog,
  approvalHandlerFor,
  questionHandlerFor,
  presentFollowUp, runAgentBatch,
} from '../../src/bridge/run-flow.js';
import type { StreamingChannel } from '../../src/bridge/types.js';
import { SessionStore } from '../../src/session/store.js';
import { WorkspaceStore } from '../../src/workspace/store.js';
import { channelStubs } from '../fixtures/channel.js';

const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function fakeAdapter(events: AgentEvent[]): AgentAdapter {
  return {
    ...agentStub(),
    run(): AgentRun {
      return {
        runId: 'run-1',
        events: (async function* () {
          yield* events;
        })(),
        stop: vi.fn().mockResolvedValue(undefined),
        waitForExit: async () => true,
        steer: async () => undefined,
      };
    },
  };
}

function makeChannel(): {
  channel: StreamingChannel;
  updates: object[];
  messages: string[];
} {
  const updates: object[] = [];
  const messages: string[] = [];
  const channel: StreamingChannel = {
    ...channelStubs(),
    addReaction: vi.fn().mockResolvedValue('reaction-1'),
    removeReaction: vi.fn().mockResolvedValue(undefined),
    async sendMarkdown(_chatId, markdown) {
      messages.push(markdown);
    },
    async openCard(_chatId, initial) {
      updates.push(initial);
      return {
        update: (card) => { updates.push(card); },
        settle: async (card) => { updates.push(card); },
      };
    },
  };
  return { channel, updates, messages };
}

describe('runAgentBatch', () => {
  it('injects the channel context on every turn', async () => {
    let prompt = '';
    const base = fakeAdapter([{ type: 'done', sessionId: 'session-context', terminationReason: 'normal' }]);
    const adapter = { ...base, run: (options: Parameters<AgentAdapter['run']>[0]) => { prompt = options.prompt; return base.run(options); } } as AgentAdapter;
    await runAgentBatch({
      scope: 'chat-context', chatId: 'chat-context', messages: ['hello'], agent: agentOf(adapter),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), channel: makeChannel().channel, defaultWorkspace: '/tmp/project',
      channelContext: {
        channel: 'lark-bot', tenant: 'feishu', chatType: 'p2p', scope: 'chat-context', bridgeProfile: 'default', adapter: 'test', tools: [],
        language: { ui: 'per-viewer', plain: 'bilingual', agent: 'auto' }, secretCollection: 'available',
      },
    });
    expect(prompt).toContain('[Channel context — trusted bridge metadata]');
    expect(prompt).toContain('scope: chat-context');
  });

  it.each([
    ['quick', 'Answer directly with only the necessary investigation'],
    ['balanced', 'Balance speed with reasonable investigation and verification'],
    ['deep', 'Investigate thoroughly and verify assumptions and results'],
  ] as const)('applies the %s execution mode to the next adapter run', async (executionMode, instruction) => {
    let prompt = '';
    const adapter = fakeAdapter([
      { type: 'done', sessionId: 'session-mode', terminationReason: 'normal' },
    ]);
    const originalRun = adapter.run.bind(adapter);
    adapter.run = (options) => {
      prompt = options.prompt;
      return originalRun(options);
    };

    await runAgentBatch({
      scope: 'chat-mode', chatId: 'chat-mode', messages: ['handle this'], executionMode,
      agent: agentOf(adapter), sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), channel: makeChannel().channel, defaultWorkspace: '/tmp/project',
    });

    expect(prompt).toContain(`[Execution mode: ${executionMode}]`);
    expect(prompt).toContain(instruction);
    expect(prompt).toContain('The mode changes neither the permission rules nor the scope');
  });

  it('reports durable stage checkpoints and a terminal outcome without storing hidden content', async () => {
    const checkpoints: Array<Record<string, unknown>> = [];
    const outcome = await runAgentBatch({
      scope: 'chat-ledger', chatId: 'chat-ledger', messages: ['do work'],
      agent: agentOf(fakeAdapter([
        { type: 'system', sessionId: 'session-ledger', cwd: '/tmp/project', model: 'm' },
        { type: 'thinking', delta: 'private chain content' },
        { type: 'tool_use', id: 'tool-1', name: 'bash', input: { command: 'secret' } },
        { type: 'tool_result', id: 'tool-1', output: 'done', isError: false },
        { type: 'final_text', content: 'complete' },
        { type: 'done', sessionId: 'session-ledger', terminationReason: 'normal' },
      ])),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), channel: makeChannel().channel, defaultWorkspace: '/tmp/project',
      onCheckpoint: async (checkpoint) => { checkpoints.push(checkpoint); },
    });

    expect(outcome).toBe('completed');
    expect(checkpoints.map((entry) => [entry.stage, entry.detail])).toEqual([
      ['starting', undefined], ['starting', undefined], ['thinking', undefined], ['tool', 'bash'],
      ['responding', undefined], ['finalizing', undefined],
    ]);
    expect(JSON.stringify(checkpoints)).not.toContain('private chain content');
    expect(JSON.stringify(checkpoints)).not.toContain('secret');
  });

  it('does not abandon a live run when checkpoint persistence is temporarily unavailable', async () => {
    const activeRuns = new ActiveRuns();
    const outcome = await runAgentBatch({
      scope: 'chat-ledger-failure', chatId: 'chat-ledger-failure', messages: ['continue'],
      agent: agentOf(fakeAdapter([
        { type: 'system', sessionId: 'session-ledger', cwd: '/tmp/project', model: 'm' },
        { type: 'final_text', content: 'complete' },
        { type: 'done', sessionId: 'session-ledger', terminationReason: 'normal' },
      ])),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns, channel: makeChannel().channel, defaultWorkspace: '/tmp/project',
      onCheckpoint: vi.fn().mockRejectedValue(new Error('disk unavailable')),
    });

    expect(outcome).toBe('completed');
    expect(activeRuns.count('chat-ledger-failure')).toBe(0);
  });

  it('resumes each workspace independently across A to B to A switches', async () => {
    const sessions = new SessionStore(':memory:');
    const workspaces = new WorkspaceStore(':memory:');
    const observed: Array<{ cwd: string; sessionId: string | undefined }> = [];
    const adapter: AgentAdapter = {
      ...agentStub(),
      run(options): AgentRun {
        const cwd = options.cwd ?? '';
        observed.push({ cwd, sessionId: options.sessionId });
        const id = options.sessionId ?? (cwd.endsWith('a') ? 'session-a' : 'session-b');
        return {
          runId: options.runId,
          events: (async function* () {
            yield { type: 'system' as const, sessionId: id, cwd, model: undefined };
            yield { type: 'final_text' as const, content: `done ${cwd}` };
            yield { type: 'done' as const, sessionId: id, terminationReason: 'normal' as const };
          })(),
          stop: vi.fn().mockResolvedValue(undefined),
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };
    const shared = {
      scope: 'chat-workspaces', chatId: 'chat-workspaces', agent: agentOf(adapter), sessions, workspaces,
      activeRuns: new ActiveRuns(), channel: makeChannel().channel, defaultWorkspace: '/tmp/a',
    };

    await runAgentBatch({ ...shared, messages: ['a1'], workspaceCwd: '/tmp/a' });
    await runAgentBatch({ ...shared, messages: ['b1'], workspaceCwd: '/tmp/b' });
    await runAgentBatch({ ...shared, messages: ['a2'], workspaceCwd: '/tmp/a' });

    expect(observed).toEqual([
      { cwd: '/tmp/a', sessionId: undefined },
      { cwd: '/tmp/b', sessionId: undefined },
      { cwd: '/tmp/a', sessionId: 'session-a' },
    ]);
    expect(sessions.resumeFor('chat-workspaces', '/tmp/b', 'test')).toBe('session-b');
    expect(sessions.historyFor('chat-workspaces', '/tmp/a')).toHaveLength(4);
    expect(sessions.historyFor('chat-workspaces', '/tmp/b')).toHaveLength(2);
  });

  it('includes exact trusted peer identities and handoff instructions in the agent prompt', async () => {
    let prompt = '';
    const adapter = fakeAdapter([
      { type: 'done', sessionId: 'session-peer', terminationReason: 'normal' },
    ]);
    const originalRun = adapter.run.bind(adapter);
    adapter.run = (options) => {
      prompt = options.prompt;
      return originalRun(options);
    };
    const fake = makeChannel();
    await runAgentBatch({
      scope: 'chat-peers', chatId: 'chat-peers', messages: ['handoff after completion'],
      agent: agentOf(adapter), sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), channel: fake.channel, defaultWorkspace: '/tmp/project',
      collaborationPeers: [
        { name: 'reviewer', openId: 'ou_reviewer_bot', displayName: 'Reviewer Bot' },
      ],
    });
    expect(prompt).toContain('reviewer (Reviewer Bot): open_id=ou_reviewer_bot');
    expect(prompt).toContain('mention_user_ids');
    expect(prompt).toContain('Never guess an identity');
  });

  it('pauses the idle watchdog for a native-session callback approval', async () => {
    const approvals = new ApprovalRegistry();
    const stop = vi.fn().mockResolvedValue(undefined);
    const adapter: AgentAdapter = {
      ...agentStub(),
      run(): AgentRun {
        return {
          runId: 'run-callback', stop, steer: async () => undefined, waitForExit: async () => true,
          events: (async function* () {
            yield { type: 'system', sessionId: 'native-session', cwd: '/tmp/project', model: 'm' } as AgentEvent;
            const pending = approvals.register('chat-callback-timeout', {
              id: 'approval-callback', sessionId: 'native-session', toolName: 'bash',
              reason: 'test', options: [],
            }, 'native-session');
            setTimeout(() => approvals.resolve(
              'chat-callback-timeout', 'approval-callback', 'allowed-once',
            ), 60);
            await pending;
            yield { type: 'done', sessionId: 'native-session', terminationReason: 'normal' } as AgentEvent;
          })(),
        };
      },
    };
    const fake = makeChannel();
    await runAgentBatch({
      scope: 'chat-callback-timeout', chatId: 'chat-callback-timeout', messages: ['run'],
      agent: agentOf(adapter), sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), approvals, channel: fake.channel,
      defaultWorkspace: '/tmp/project', runTimeoutMs: 20,
    });
    expect(stop).not.toHaveBeenCalled();
    expect(approvals.pendingCount('chat-callback-timeout')).toBe(0);
  });

  it('does not cancel another concurrent run approval when this run completes', async () => {
    const approvals = new ApprovalRegistry();
    const approvalA = approvals.register('chat-concurrent-approval', {
      id: 'approval-a', sessionId: 'session-a', toolName: 'bash', reason: 'A', options: [],
    }, 'run-a');
    const fake = makeChannel();

    await runAgentBatch({
      scope: 'chat-concurrent-approval',
      chatId: 'chat-concurrent-approval',
      messages: ['run B'],
      agent: agentOf(fakeAdapter([
        { type: 'system', sessionId: 'session-b', cwd: '/tmp/project', model: 'm' },
        { type: 'done', sessionId: 'session-b', terminationReason: 'normal' },
      ])),
      sessions: new SessionStore(':memory:'),
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      approvals,
      channel: fake.channel,
      defaultWorkspace: '/tmp/project',
    });

    expect(approvals.pendingCount('chat-concurrent-approval', 'run-a')).toBe(1);
    approvals.resolve('chat-concurrent-approval', 'approval-a', 'allowed-once');
    await expect(approvalA).resolves.toBe('allowed-once');
  });

  it('does not cancel another concurrent session question when this run completes', async () => {
    const questions = new QuestionRegistry();
    const questionA = questions.register(
      'chat-concurrent-question',
      { kind: 'text', question: 'A?' },
      'session-a',
    );
    questions.bindMessage('chat-concurrent-question', questionA.id, 'card-a');
    const fake = makeChannel();

    await runAgentBatch({
      scope: 'chat-concurrent-question',
      chatId: 'chat-concurrent-question',
      messages: ['run B'],
      agent: agentOf(fakeAdapter([
        { type: 'system', sessionId: 'session-b', cwd: '/tmp/project', model: 'm' },
        { type: 'done', sessionId: 'session-b', terminationReason: 'normal' },
      ])),
      sessions: new SessionStore(':memory:'),
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      questions,
      channel: fake.channel,
      defaultWorkspace: '/tmp/project',
    });

    expect(questions.pendingForMessage('card-a')?.id).toBe(questionA.id);
    questions.resolve('chat-concurrent-question', questionA.id, 'A answer');
    await expect(questionA.promise).resolves.toBe('A answer');
  });

  it('sends the final answer as a separate markdown message with reply routing', async () => {
    const sent: Array<{ markdown: string; options: unknown }> = [];
    const fake = makeChannel();
    fake.channel.sendMarkdown = async (_chatId, markdown, options) => {
      sent.push({ markdown, options });
    };
    await runAgentBatch({
      scope: 'chat-final',
      chatId: 'chat-final',
      messages: ['answer me'],
      agent: agentOf(fakeAdapter([
        { type: 'thinking', delta: 'reasoning detail' },
        { type: 'final_text', content: '**Final answer**' },
        { type: 'done', sessionId: 's-final', terminationReason: 'normal' },
      ])),
      sessions: new SessionStore(':memory:'),
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      channel: fake.channel,
      defaultWorkspace: '/tmp/project',
      replyTo: 'om_source',
    });
    expect(sent).toEqual([{ markdown: '**Final answer**', options: { replyTo: 'om_source' } }]);
    expect(JSON.stringify(fake.updates)).not.toContain('**Final answer**');
    expect(JSON.stringify(fake.updates)).not.toContain('reasoning detail');
  });

  it('routes a final answer through the configured reply dispatcher seam', async () => {
    const fake = makeChannel();
    const deliverFinalReply = vi.fn().mockResolvedValue(undefined);
    await runAgentBatch({
      scope: 'chat-batched', chatId: 'chat-batched', messages: ['answer me'],
      agent: agentOf(fakeAdapter([
        { type: 'final_text', content: 'batched answer' },
        { type: 'done', sessionId: 's-batched', terminationReason: 'normal' },
      ])),
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(), channel: fake.channel, defaultWorkspace: '/tmp/project',
      replyTo: 'm-source', deliverFinalReply,
    });
    expect(deliverFinalReply).toHaveBeenCalledOnce();
    expect(deliverFinalReply).toHaveBeenCalledWith('chat-batched', 'chat-batched', 'batched answer', { replyTo: 'm-source' });
  });

  it('answers without a card when no tool ran, and clears the active run', async () => {
    const events: AgentEvent[] = [
      { type: 'system', sessionId: 'session-1', cwd: '/tmp/project', model: undefined },
      { type: 'text', delta: 'hello' },
      { type: 'done', sessionId: 'session-1', terminationReason: 'normal' },
    ];
    const sessions = new SessionStore(':memory:');
    const workspaces = new WorkspaceStore(':memory:');
    const activeRuns = new ActiveRuns();
    const fake = makeChannel();

    await runAgentBatch({
      scope: 'chat-a',
      chatId: 'chat-a',
      messages: ['fix it'],
      agent: agentOf(fakeAdapter(events)),
      sessions,
      workspaces,
      activeRuns,
      channel: fake.channel,
      defaultWorkspace: '/tmp/project',
    });

    expect(sessions.resumeFor('chat-a', '/tmp/project', 'test')).toBe('session-1');
    expect(activeRuns.count('chat-a')).toBe(0);
    expect(fake.updates).toEqual([]);
    expect(fake.messages).toEqual(['hello']);
  });

  it('records real usage and context events for the current scope session', async () => {
    const sessions = new SessionStore(':memory:');
    await runAgentBatch({
      scope: 'chat-metrics',
      chatId: 'chat-metrics',
      messages: ['measure this'],
      agent: agentOf(fakeAdapter([
        { type: 'system', sessionId: 'session-metrics', cwd: '/tmp/project', model: 'm' },
        {
          type: 'usage',
          inputTokens: 10,
          outputTokens: 4,
          cacheReadTokens: 20,
          cacheWriteTokens: 2,
        },
        { type: 'context_usage', usedTokens: 36, contextWindow: 128 },
        { type: 'done', sessionId: 'session-metrics', terminationReason: 'normal' },
      ])),
      sessions,
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      channel: makeChannel().channel,
      defaultWorkspace: '/tmp/project',
    });

    expect(sessions.metricsFor('chat-metrics', '/tmp/project', {
      sessionId: 'session-metrics',
      model: 'm',
    })).toEqual({
      inputTokens: 10,
      outputTokens: 4,
      cacheReadTokens: 20,
      cacheWriteTokens: 2,
      contextUsedTokens: 36,
      contextWindow: 128,
    });
  });

  it('does not attribute an interleaved run context snapshot to the current session', async () => {
    let releaseAContext!: () => void;
    let releaseAFinish!: () => void;
    let releaseBFinish!: () => void;
    let markASystemReady!: () => void;
    let markAContextReady!: () => void;
    let markBContextReady!: () => void;
    const aContextGate = new Promise<void>((resolve) => { releaseAContext = resolve; });
    const aFinishGate = new Promise<void>((resolve) => { releaseAFinish = resolve; });
    const bFinishGate = new Promise<void>((resolve) => { releaseBFinish = resolve; });
    const aSystemReady = new Promise<void>((resolve) => { markASystemReady = resolve; });
    const aContextReady = new Promise<void>((resolve) => { markAContextReady = resolve; });
    const bContextReady = new Promise<void>((resolve) => { markBContextReady = resolve; });
    let runNumber = 0;
    const adapter: AgentAdapter = {
      ...agentStub(),
      run(options): AgentRun {
        runNumber += 1;
        const current = runNumber;
        return {
          runId: options.runId,
          events: (async function* () {
            if (current === 1) {
              yield { type: 'system', sessionId: 'session-a', cwd: '/tmp/project', model: 'm' };
              markASystemReady();
              await aContextGate;
              yield { type: 'context_usage', usedTokens: 80, contextWindow: 100 };
              markAContextReady();
              await aFinishGate;
              yield { type: 'done', sessionId: 'session-a', terminationReason: 'normal' };
              return;
            }
            yield { type: 'system', sessionId: 'session-b', cwd: '/tmp/project', model: 'm' };
            yield { type: 'context_usage', usedTokens: 20, contextWindow: 100 };
            markBContextReady();
            await bFinishGate;
            yield { type: 'done', sessionId: 'session-b', terminationReason: 'normal' };
          })(),
          stop: vi.fn().mockResolvedValue(undefined),
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };
    const sessions = new SessionStore(':memory:');
    const activeRuns = new ActiveRuns();
    const shared = {
      scope: 'chat-concurrent',
      chatId: 'chat-concurrent',
      agent: agentOf(adapter),
      sessions,
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns,
      channel: makeChannel().channel,
      defaultWorkspace: '/tmp/project',
      provider: 'gateway',
      model: 'm',
    };

    const runA = runAgentBatch({ ...shared, messages: ['run a'] });
    await aSystemReady;
    const runB = runAgentBatch({ ...shared, messages: ['run b'] });
    await bContextReady;
    releaseAContext();
    await aContextReady;

    expect(sessions.resumeFor('chat-concurrent', '/tmp/project', 'test')).toBe('session-b');
    expect(sessions.metricsFor('chat-concurrent', '/tmp/project', {
      sessionId: 'session-b',
      model: 'gateway/m',
    })).toEqual({ contextUsedTokens: 20, contextWindow: 100 });
    expect(sessions.metricsFor('chat-concurrent', '/tmp/project', {
      sessionId: 'session-a',
      model: 'gateway/m',
    })).toEqual({ contextUsedTokens: 80, contextWindow: 100 });

    releaseAFinish();
    releaseBFinish();
    await Promise.all([runA, runB]);
  });

  it('reports the idle timeout and stops the run after the wall-clock deadline', async () => {
    let release: (() => void) | undefined;
    const stopped = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stop = vi.fn(async () => {
      release?.();
    });

    const adapter: AgentAdapter = {
      ...agentStub(),
      run(): AgentRun {
        return {
          runId: 'run-timeout',
          events: (async function* () {
            yield { type: 'text', delta: 'still going' };
            await stopped;
          })(),
          stop,
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };

    const sessions = new SessionStore(':memory:');
    const workspaces = new WorkspaceStore(':memory:');
    const activeRuns = new ActiveRuns();
    const fake = makeChannel();

    await runAgentBatch({
      scope: 'chat-timeout',
      chatId: 'chat-timeout',
      messages: ['long task'],
      agent: agentOf(adapter),
      sessions,
      workspaces,
      activeRuns,
      channel: fake.channel,
      defaultWorkspace: '/tmp/project',
      runTimeoutMs: 10,
    });

    expect(stop).toHaveBeenCalledTimes(1);
    const lastText = fake.messages.at(-1) ?? '';
    expect(lastText).toContain('没有任何进展');
    expect(activeRuns.count('chat-timeout')).toBe(0);
  });

  it('pauses the idle watchdog while a question is pending', async () => {
    let release: (() => void) | undefined;
    const stopped = new Promise<void>((resolve) => { release = resolve; });
    const stop = vi.fn(async () => { release?.(); });
    const questions = new QuestionRegistry();
    const gate = questions.register('chat-ask', { kind: 'text', question: '?' }, 'session-ask');
    const adapter: AgentAdapter = {
      ...agentStub(),
      run: () => ({
        runId: 'run-ask',
        events: (async function* () {
          yield {
            type: 'system',
            sessionId: 'session-ask',
            cwd: '/tmp/project',
            model: undefined,
          };
          yield { type: 'text', delta: 'asking' };
          await stopped;
        })(),
        stop,
        waitForExit: async () => true,
        steer: async () => undefined,
      }),
    };
    setTimeout(() => {
      questions.resolve('chat-ask', gate.id, 'yes');
    }, 35);
    const started = Date.now();
    const fake = makeChannel();
    await runAgentBatch({
      scope: 'chat-ask',
      chatId: 'chat-ask',
      messages: ['large task'],
      agent: agentOf(adapter),
      sessions: new SessionStore(':memory:'),
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      questions,
      channel: fake.channel,
      defaultWorkspace: '/tmp/project',
      runTimeoutMs: 10,
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(35);
    expect(stop).toHaveBeenCalledOnce();
  });

  it('does not cancel or inherit a question of another concurrent session', async () => {
    const questions = new QuestionRegistry();
    const otherGate = questions.register('chat-ask', { kind: 'text', question: '?' }, 'session-a');
    const stop = vi.fn(async () => undefined);
    const adapter: AgentAdapter = {
      ...agentStub(),
      run: () => ({
        runId: 'run-b',
        events: (async function* () {
          yield {
            type: 'system',
            sessionId: 'session-b',
            cwd: '/tmp/project',
            model: undefined,
          };
          await new Promise((resolve) => setTimeout(resolve, 25));
        })(),
        stop,
        waitForExit: async () => true,
        steer: async () => undefined,
      }),
    };

    await runAgentBatch({
      scope: 'chat-ask',
      chatId: 'chat-ask',
      messages: ['second task'],
      agent: agentOf(adapter),
      sessions: new SessionStore(':memory:'),
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      questions,
      channel: makeChannel().channel,
      defaultWorkspace: '/tmp/project',
      runTimeoutMs: 10,
    });

    expect(stop).toHaveBeenCalledOnce();
    expect(questions.pendingCount('chat-ask', 'session-a')).toBe(1);
    questions.resolve('chat-ask', otherGate.id, 'yes');
    await expect(otherGate.promise).resolves.toBe('yes');
  });

  it('keeps a run alive while events keep arriving and only stops after idle', async () => {
    const stop = vi.fn(async () => {});
    const adapter: AgentAdapter = {
      ...agentStub(),
      run(): AgentRun {
        return {
          runId: 'run-busy',
          events: (async function* () {
            // Stream activity for several timeout windows: the watchdog must
            // keep re-arming instead of killing an active run.
            const untilMs = Date.now() + 90;
            while (Date.now() < untilMs) {
              yield { type: 'text', delta: 'working…' };
              await new Promise((resolve) => setTimeout(resolve, 5));
            }
            // Then go quiet: the idle watchdog should fire shortly after.
            await new Promise(() => {});
          })(),
          stop,
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };

    const sessions = new SessionStore(':memory:');
    const workspaces = new WorkspaceStore(':memory:');
    const activeRuns = new ActiveRuns();
    const fake = makeChannel();

    const started = Date.now();
    await runAgentBatch({
      scope: 'chat-busy',
      chatId: 'chat-busy',
      messages: ['long task'],
      agent: agentOf(adapter),
      sessions,
      workspaces,
      activeRuns,
      channel: fake.channel,
      defaultWorkspace: '/tmp/project',
      runTimeoutMs: 15,
    });
    const durationMs = Date.now() - started;

    expect(stop).toHaveBeenCalledTimes(1);
    // Survived multiple 15 ms timeout windows thanks to activity resets.
    expect(durationMs).toBeGreaterThanOrEqual(60);
    const lastText = fake.messages.at(-1) ?? '';
    expect(lastText).toContain('没有任何进展');
    expect(activeRuns.count('chat-busy')).toBe(0);
  });

  it('does not replay history when resuming a native session', async () => {
    let observedPrompt: string | undefined;
    let observedSessionId: string | undefined;
    const adapter: AgentAdapter = {
      ...agentStub(),
      run(options): AgentRun {
        observedPrompt = options.prompt;
        observedSessionId = options.sessionId;
        return {
          runId: options.runId,
          events: (async function* () {
            yield {
              type: 'system',
              sessionId: 'session-1',
              cwd: '/tmp/project',
              model: undefined,
            };
            yield { type: 'final_text', content: 'I remember.' };
            yield { type: 'done', sessionId: 'session-1', terminationReason: 'normal' };
          })(),
          stop: vi.fn().mockResolvedValue(undefined),
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };
    const sessions = new SessionStore(':memory:');
    sessions.recordExchange('chat-a', '/tmp/project', ['my name is Bob'], 'Nice to meet you.');
    sessions.set('chat-a', 'test', 'session-1', '/tmp/project');

    await runAgentBatch({
      scope: 'chat-a',
      chatId: 'chat-a',
      messages: ['what did I just say?'],
      agent: agentOf(adapter),
      sessions,
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      channel: makeChannel().channel,
      defaultWorkspace: '/tmp/project',
    });

    expect(observedSessionId).toBe('session-1');
    expect(observedPrompt).not.toContain('my name is Bob');
    expect(observedPrompt).not.toContain('Nice to meet you.');
    expect(observedPrompt).toContain('what did I just say?');
  });

  it('falls back to a fresh session when a native resume fails', async () => {
    const calls: Array<{ prompt: string; sessionId: string | undefined }> = [];
    let first = true;
    const adapter: AgentAdapter = {
      ...agentStub(),
      run(options): AgentRun {
        calls.push({ prompt: options.prompt, sessionId: options.sessionId });
        if (first) {
          first = false;
          return {
            runId: options.runId,
            events: (async function* () {
              yield {
                type: 'system',
                sessionId: 'session-1',
                cwd: '/tmp/project',
                model: undefined,
              };
              yield { type: 'error', message: 'no such session', terminationReason: 'failed', resumeRejected: true };
            })(),
            stop: vi.fn().mockResolvedValue(undefined),
            waitForExit: async () => true,
            steer: async () => undefined,
          };
        }
        return {
          runId: options.runId,
          events: (async function* () {
            yield { type: 'final_text', content: 'recovered' };
            yield { type: 'done', sessionId: undefined, terminationReason: 'normal' };
          })(),
          stop: vi.fn().mockResolvedValue(undefined),
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };
    const sessions = new SessionStore(':memory:');
    sessions.recordExchange('chat-a', '/tmp/project', ['my name is Bob'], 'Nice to meet you.');
    sessions.set('chat-a', 'test', 'session-1', '/tmp/project');
    const fake = makeChannel();

    await runAgentBatch({
      scope: 'chat-a',
      chatId: 'chat-a',
      messages: ['new message'],
      agent: agentOf(adapter),
      sessions,
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      channel: fake.channel,
      defaultWorkspace: '/tmp/project',
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.sessionId).toBe('session-1');
    expect(calls[1]?.sessionId).toBeUndefined();
    // The fresh-session attempt replays the transcript.
    expect(calls[1]?.prompt).toContain('my name is Bob');
    // Only the recovered final answer is sent; no failure message is surfaced.
    expect(fake.messages).toEqual([expect.stringContaining('已带着聊天记录开了新会话'), 'recovered']);
    expect(JSON.stringify(fake.updates)).not.toContain('no such session');
    expect(JSON.stringify(fake.updates)).not.toContain('agent 失败');
    expect(sessions.resumeFor('chat-a', '/tmp/project', 'test')).toBeUndefined();
    expect(sessions.historyFor('chat-a', '/tmp/project')).toEqual([
      { role: 'user', content: 'my name is Bob' },
      { role: 'assistant', content: 'Nice to meet you.' },
      { role: 'user', content: 'new message' },
      { role: 'assistant', content: 'recovered' },
    ]);
  });

  it('does not send a persisted binding to a runtime that cannot resume it', async () => {
    let observedPrompt = '';
    let observedSessionId: string | undefined;
    const adapter: AgentAdapter = {
      ...agentStub(),
      canResume: () => false,
      run(options): AgentRun {
        observedPrompt = options.prompt;
        observedSessionId = options.sessionId;
        return {
          runId: options.runId,
          events: (async function* () {
            yield {
              type: 'system',
              sessionId: 'session-fresh',
              cwd: '/tmp/project',
              model: undefined,
            };
            yield { type: 'final_text', content: 'continued from bridge history' };
            yield { type: 'done', sessionId: 'session-fresh', terminationReason: 'normal' };
          })(),
          stop: vi.fn().mockResolvedValue(undefined),
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };
    const sessions = new SessionStore(':memory:');
    sessions.recordExchange('chat-a', '/tmp/project', ['my name is Bob'], 'Nice to meet you.');
    sessions.set('chat-a', 'test', 'session-from-dead-runtime', '/tmp/project');

    await runAgentBatch({
      scope: 'chat-a',
      chatId: 'chat-a',
      messages: ['continue'],
      agent: agentOf(adapter),
      sessions,
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      channel: makeChannel().channel,
      defaultWorkspace: '/tmp/project',
    });

    expect(observedSessionId).toBeUndefined();
    expect(observedPrompt).toContain('my name is Bob');
    expect(sessions.resumeFor('chat-a', '/tmp/project', 'test')).toBe('session-fresh');
  });

  it('terminalizes a resumed run when its first error is not session-related', async () => {
    const calls: Array<{ sessionId: string | undefined }> = [];
    const adapter: AgentAdapter = {
      ...agentStub(),
      run(options): AgentRun {
        calls.push({ sessionId: options.sessionId });
        return {
          runId: options.runId,
          events: (async function* () {
            yield {
              type: 'error',
              message: 'Model "vision-exp" does not accept image input.',
              terminationReason: 'failed',
            };
          })(),
          stop: vi.fn().mockResolvedValue(undefined),
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };
    const sessions = new SessionStore(':memory:');
    sessions.set('chat-a', 'test', 'session-1', '/tmp/project');
    const fake = makeChannel();

    const outcome = await runAgentBatch({
      scope: 'chat-a',
      chatId: 'chat-a',
      messages: ['inspect this image'],
      agent: agentOf(adapter),
      sessions,
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      channel: fake.channel,
      defaultWorkspace: '/tmp/project',
    });

    expect(outcome).toBe('failed');
    expect(calls).toEqual([{ sessionId: 'session-1' }]);
    expect(sessions.resumeFor('chat-a', '/tmp/project', 'test')).toBe('session-1');
    const lastCard = fake.messages.at(-1);
    expect(lastCard).toContain('运行失败');
    expect(lastCard).not.toContain('思考中');
  });

  it('terminalizes a resumed run when a non-session error is thrown before activity', async () => {
    const adapter: AgentAdapter = {
      ...agentStub(),
      run(options): AgentRun {
        return {
          runId: options.runId,
          events: (async function* () {
            throw new Error('provider transport unavailable');
          })(),
          stop: vi.fn().mockResolvedValue(undefined),
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };
    const sessions = new SessionStore(':memory:');
    sessions.set('chat-a', 'test', 'session-1', '/tmp/project');
    const fake = makeChannel();

    const outcome = await runAgentBatch({
      scope: 'chat-a',
      chatId: 'chat-a',
      messages: ['continue'],
      agent: agentOf(adapter),
      sessions,
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      channel: fake.channel,
      defaultWorkspace: '/tmp/project',
    });

    expect(outcome).toBe('failed');
    expect(sessions.resumeFor('chat-a', '/tmp/project', 'test')).toBe('session-1');
    const lastCard = fake.messages.at(-1);
    expect(lastCard).toContain('运行失败');
    expect(lastCard).not.toContain('思考中');
  });

  it('does not fall back when a resumed run errors after real activity', async () => {
    const calls: Array<{ sessionId: string | undefined }> = [];
    const adapter: AgentAdapter = {
      ...agentStub(),
      run(options): AgentRun {
        calls.push({ sessionId: options.sessionId });
        return {
          runId: options.runId,
          events: (async function* () {
            yield {
              type: 'system',
              sessionId: 'session-1',
              cwd: '/tmp/project',
              model: undefined,
            };
            yield { type: 'text', delta: 'working…' };
            yield {
              type: 'error',
              message: 'upstream provider failed mid-task',
              terminationReason: 'failed',
            };
          })(),
          stop: vi.fn().mockResolvedValue(undefined),
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };
    const sessions = new SessionStore(':memory:');
    sessions.recordExchange('chat-a', '/tmp/project', ['my name is Bob'], 'Nice to meet you.');
    sessions.set('chat-a', 'test', 'session-1', '/tmp/project');
    const fake = makeChannel();

    await runAgentBatch({
      scope: 'chat-a',
      chatId: 'chat-a',
      messages: ['new message'],
      agent: agentOf(adapter),
      sessions,
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      channel: fake.channel,
      defaultWorkspace: '/tmp/project',
    });

    // Only one attempt: a mid-task failure is not a session-level problem.
    expect(calls).toHaveLength(1);
    // What was already said stays, and the reason is not hidden.
    expect(fake.messages).toEqual(['working…', expect.stringContaining('运行失败')]);
    expect(fake.messages[1]).toContain('upstream provider failed mid-task');
    expect(sessions.resumeFor('chat-a', '/tmp/project', 'test')).toBe('session-1');
  });

  it('runs in the project of the group, whatever the default directory is', async () => {
    let observedCwd: string | undefined;
    const adapter: AgentAdapter = {
      ...agentStub(),
      run(options): AgentRun {
        observedCwd = options.cwd;
        return {
          runId: options.runId,
          events: (async function* () {
            yield { type: 'done', sessionId: undefined, terminationReason: 'normal' };
          })(),
          stop: vi.fn().mockResolvedValue(undefined),
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };
    const workspaces = new WorkspaceStore(':memory:');
    workspaces.bindProject({ chatId: 'chat-a', name: 'shop', cwd: '/work/shop', members: ['ou'], lastOpened: 1 });

    await runAgentBatch({
      scope: 'chat-a',
      chatId: 'chat-a',
      messages: ['work on the feature'],
      agent: agentOf(adapter),
      sessions: new SessionStore(':memory:'),
      workspaces,
      activeRuns: new ActiveRuns(),
      channel: makeChannel().channel,
      defaultWorkspace: '/tmp/project',
    });

    expect(observedCwd).toBe('/work/shop');
  });

  it('includes persisted conversation history in the next prompt', async () => {
    let observedPrompt: string | undefined;
    const adapter: AgentAdapter = {
      ...agentStub(),
      run(options): AgentRun {
        observedPrompt = options.prompt;
        return {
          runId: options.runId,
          events: (async function* () {
            yield { type: 'final_text', content: 'I remember.' };
            yield { type: 'done', sessionId: undefined, terminationReason: 'normal' };
          })(),
          stop: vi.fn().mockResolvedValue(undefined),
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };
    const sessions = new SessionStore(':memory:');
    sessions.recordExchange('chat-a', '/tmp/project', ['my name is Bob'], 'Nice to meet you.');

    await runAgentBatch({
      scope: 'chat-a',
      chatId: 'chat-a',
      messages: ['what did I just say?'],
      agent: agentOf(adapter),
      sessions,
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      channel: makeChannel().channel,
      defaultWorkspace: '/tmp/project',
    });

    expect(observedPrompt).toContain('my name is Bob');
    expect(observedPrompt).toContain('Nice to meet you.');
    expect(observedPrompt).toContain('what did I just say?');
    expect(sessions.historyFor('chat-a', '/tmp/project')).toEqual([
      { role: 'user', content: 'my name is Bob' },
      { role: 'assistant', content: 'Nice to meet you.' },
      { role: 'user', content: 'what did I just say?' },
      { role: 'assistant', content: 'I remember.' },
    ]);
  });

  it('gives concurrent runs in one scope fresh sessions and tracks both', async () => {
    const sessions = new SessionStore(':memory:');
    const workspaces = new WorkspaceStore(':memory:');
    const activeRuns = new ActiveRuns();
    const requestedSessions: Array<string | undefined> = [];
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const makeAdapter = (sessionId: string) => {
      const adapter: AgentAdapter = {
        ...agentStub(),
        run(options): AgentRun {
          requestedSessions.push(options.sessionId);
          return {
            runId: options.runId,
            events: (async function* () {
              yield { type: 'system', sessionId, cwd: '/tmp/project', model: undefined };
              await gate;
              yield { type: 'done', sessionId, terminationReason: 'normal' };
            })(),
            stop: vi.fn().mockResolvedValue(undefined),
            waitForExit: async () => true,
            steer: async () => undefined,
          };
        },
      };
      return adapter;
    };

    const channel = makeChannel();
    const first = runAgentBatch({
      scope: 'chat-a',
      chatId: 'chat-a',
      messages: ['task one'],
      agent: agentOf(makeAdapter('run-a')),
      sessions,
      workspaces,
      activeRuns,
      channel: channel.channel,
      defaultWorkspace: '/tmp/project',
      maxConcurrency: 2,
    });
    // Give the first run a moment to register before starting the second.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = runAgentBatch({
      scope: 'chat-a',
      chatId: 'chat-a',
      messages: ['task two'],
      agent: agentOf(makeAdapter('run-b')),
      sessions,
      workspaces,
      activeRuns,
      channel: channel.channel,
      defaultWorkspace: '/tmp/project',
      maxConcurrency: 2,
    });

    await vi.waitFor(() => expect(activeRuns.count('chat-a')).toBe(2));
    release?.();
    await Promise.all([first, second]);

    expect(requestedSessions[0]).toBeUndefined(); // first run: no resume available
    expect(requestedSessions[1]).toBeUndefined(); // concurrent run: never shares a session
    expect(activeRuns.count('chat-a')).toBe(0);
  });

  it('waits for a free slot instead of refusing the message', async () => {
    const sessions = new SessionStore(':memory:');
    const workspaces = new WorkspaceStore(':memory:');
    const activeRuns = new ActiveRuns();
    const run = vi.fn().mockReturnValue({
      runId: 'run-1',
      events: (async function* () {
        yield { type: 'done', sessionId: undefined, terminationReason: 'normal' };
      })(),
      stop: vi.fn(),
      waitForExit: async () => true,
      steer: async () => undefined,
    });
    const adapter = {
      ...agentStub(),
      run,
    } as unknown as AgentAdapter;
    activeRuns.set('chat-a', { runId: 'run-0', workspaceCwd: '/tmp/project', stop: vi.fn() });

    const fake = makeChannel();
    const outcome = runAgentBatch({
      scope: 'chat-a',
      chatId: 'chat-a',
      messages: ['waiting'],
      agent: agentOf(adapter),
      sessions,
      workspaces,
      activeRuns,
      channel: fake.channel,
      defaultWorkspace: '/tmp/project',
      maxConcurrency: 1,
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(run).not.toHaveBeenCalled();
    await activeRuns.interrupt('chat-a');
    await expect(outcome).resolves.toBe('completed');
    expect(run).toHaveBeenCalledOnce();
  });

  it('does not write a run into a conversation the user cleared meanwhile', async () => {
    const sessions = new SessionStore(':memory:');
    const adapter = {
      ...agentStub(),
      run: () => ({
        runId: 'run-1',
        events: (async function* () {
          yield { type: 'text', delta: 'old answer' };
          sessions.clear('chat-a', '/tmp/project');
          yield { type: 'system', sessionId: 'session-old', cwd: '/tmp/project', model: 'm' };
          yield { type: 'done', sessionId: undefined, terminationReason: 'interrupted' };
        })(),
        stop: vi.fn(),
        waitForExit: async () => true,
        steer: async () => undefined,
      }),
    } as unknown as AgentAdapter;
    await runAgentBatch({
      scope: 'chat-a', chatId: 'chat-a', messages: ['old question'], agent: agentOf(adapter), sessions,
      workspaces: new WorkspaceStore(':memory:'), activeRuns: new ActiveRuns(),
      channel: makeChannel().channel, defaultWorkspace: '/tmp/project',
    });
    expect(sessions.historyFor('chat-a', '/tmp/project')).toEqual([]);
    expect(sessions.scopeForSession('session-old')).toBeUndefined();
  });

  it('injects role persona/rules into the prompt and keeps the model route', async () => {
    const sessions = new SessionStore(':memory:');
    const workspaces = new WorkspaceStore(':memory:');
    const activeRuns = new ActiveRuns();
    let prompt = '';
    const adapter: AgentAdapter = {
      ...agentStub(),
      run(options): AgentRun {
        prompt = options.prompt;
        return {
          runId: 'run-role',
          events: (async function* () {
            yield { type: 'system', sessionId: 's1', cwd: '/tmp/project', model: undefined };
            yield { type: 'done', sessionId: 's1', terminationReason: 'normal' };
          })(),
          stop: vi.fn().mockResolvedValue(undefined),
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };
    const fake = makeChannel();

    await runAgentBatch({
      scope: 'chat-a',
      chatId: 'chat-a',
      messages: ['do it'],
      agent: agentOf(adapter),
      sessions,
      workspaces,
      activeRuns,
      channel: fake.channel,
      defaultWorkspace: '/tmp/project',
      role: {
        id: 'docs',
        name: 'Documentation Writer',
        persona: 'You write precise docs.',
        model: 'fast',
        tools: 'fs,search',
        agentsMd: 'Never invent APIs.',
        createdAt: '',
        updatedAt: '',
      },
    });

    expect(prompt).toContain('Role: Documentation Writer (docs)');
    expect(prompt).toContain('You write precise docs.');
    expect(prompt).toContain('Tools guidance: fs,search');
    expect(prompt).toContain('Never invent APIs.');
    expect(prompt).toContain('do it');
  });

});

describe('what a card says about its run', () => {
  it('quotes the request and explains a question of the agent with what the agent wrote before it', async () => {
    const questions = new QuestionRegistry();
    const fake = makeChannel();
    const cards: string[] = [];
    const channel = {
      ...fake.channel,
      sendCard: async (_chatId: string, card: object) => {
        cards.push(JSON.stringify(card));
        const id = /"id":"(question-[^"]+)"/u.exec(cards.at(-1)!)?.[1];
        if (id) queueMicrotask(() => { questions.resolve('chat-a', id, '留着'); });
        return `card-${cards.length}`;
      },
    };
    const adapter = {
      ...agentStub(),
      run: (options: AgentRunOptions) => ({
        runId: options.runId,
        events: (async function* () {
          yield { type: 'system', sessionId: 's1', cwd: '/work/shop', model: 'm' };
          yield { type: 'text', delta: '旧接口还有三个调用方。' };
          yield { type: 'tool_use', id: 't1', name: 'ask', input: {} };
          await options.onUserQuestion!({
            requestId: 'r1', sessionId: 's1', signal: new AbortController().signal,
            questions: [{ id: 'q1', question: '旧接口删掉吗？', options: [], multiSelect: false }],
          });
          yield { type: 'done', sessionId: 's1', terminationReason: 'normal' };
        })(),
        stop: vi.fn(),
        waitForExit: async () => true,
        steer: async () => undefined,
      }),
    } as unknown as AgentAdapter;
    await runAgentBatch({
      scope: 'chat-a', chatId: 'chat-a', messages: ['清理支付模块'], agent: agentOf(adapter), questions,
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'), activeRuns: new ActiveRuns(),
      channel, defaultWorkspace: '/work/shop',
    });
    const card = cards.find((content) => content.includes('question-submit'));
    for (const shown of ['shop', '清理支付模块', '旧接口还有三个调用方。', '旧接口删掉吗？']) expect(card).toContain(shown);
  });
});

describe('what a turn the agent starts by itself is about', () => {
  it('keeps the request and its later additions, and drops what the agent said before them', async () => {
    const activeRuns = new ActiveRuns();
    const seen: Array<ReturnType<typeof taskOf>> = [];
    const look = () => { seen.push(taskOf(activeRuns.list('chat-a')[0]!)); };
    const runOf = (runId: string, steps: () => AsyncGenerator<unknown>) => ({
      runId, events: steps(), stop: vi.fn(), waitForExit: async () => true,
    });
    const adapter = {
      ...agentStub(),
      run: ({ runId }: AgentRunOptions) => runOf(runId, async function* () {
        yield { type: 'system', sessionId: 's1', cwd: '/w', model: 'm' };
        activeRuns.list('chat-a')[0]!.doing = '修登录页';
        yield { type: 'steered', text: '改导出' };
        yield { type: 'done', sessionId: 's1', terminationReason: 'normal' };
      }),
    } as unknown as AgentAdapter;
    const input = {
      scope: 'chat-a', chatId: 'chat-a', messages: ['修登录页'], agent: agentOf(adapter), activeRuns,
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'),
      channel: makeChannel().channel, defaultWorkspace: '/w',
    };
    await runAgentBatch(input);
    await presentFollowUp({ ...input, messages: [] }, {
      run: runOf('follow-up', async function* () {
        look();
        yield { type: 'done', sessionId: 's1', terminationReason: 'normal' };
      }) as unknown as AgentRun,
      sessionId: 's1', workspaceCwd: '/w',
    });
    expect(seen).toEqual([{ cwd: '/w', request: '修登录页', addition: '改导出' }]);
  });
});

describe('an approval in a turn the agent starts by itself', () => {
  it('belongs to that turn, and is over when the turn is', async () => {
    const approvals = new ApprovalRegistry();
    const activeRuns = new ActiveRuns();
    const sent: unknown[] = [];
    let ask: AgentRunOptions['onApprovalRequest'];
    const runOf = (runId: string, steps: () => AsyncGenerator<unknown>) => ({
      runId, events: steps(), stop: vi.fn(), waitForExit: async () => true,
    });
    const adapter = {
      ...agentStub(),
      run: (options: AgentRunOptions) => {
        ask = options.onApprovalRequest;
        return runOf(options.runId, async function* () {
          yield { type: 'system', sessionId: 's1', cwd: '/w', model: 'm' };
          yield { type: 'done', sessionId: 's1', terminationReason: 'normal' };
        });
      },
    } as unknown as AgentAdapter;
    const channel = makeChannel().channel;
    const input = {
      scope: 'chat-a', chatId: 'chat-a', messages: ['修登录页'], agent: agentOf(adapter), activeRuns, approvals, replyTo: 'om_1',
      sessions: new SessionStore(':memory:'), workspaces: new WorkspaceStore(':memory:'), defaultWorkspace: '/w',
      channel: { ...channel, sendCard: vi.fn(async (_chat: string, _card: object, options?: unknown) => { sent.push(options); return 'om_card'; }) },
    };
    await runAgentBatch(input);
    let decision: ReturnType<NonNullable<typeof ask>> | undefined;
    await presentFollowUp({ ...input, messages: [] }, {
      run: runOf('follow-up', async function* () {
        decision = ask!({ id: 'call', sessionId: 's1', toolName: 'bash', reason: undefined, options: [] });
        await vi.waitFor(() => expect(sent).not.toHaveLength(0));
        expect(approvals.pendingCount('chat-a', 'follow-up')).toBe(1);
        yield { type: 'done', sessionId: 's1', terminationReason: 'normal' };
      }) as unknown as AgentRun,
      sessionId: 's1', workspaceCwd: '/w',
    });
    await expect(decision).resolves.toMatchObject({ outcome: 'cancelled' });
    expect(approvals.pendingCount('chat-a')).toBe(0);
    // Outside a topic the card stands on its own.
    expect(sent.at(-1)).not.toHaveProperty('replyTo');
  });

  it('is withdrawn when the agent no longer waits', async () => {
    const approvals = new ApprovalRegistry();
    const controller = new AbortController();
    const decision = approvalHandlerFor({
      approvals, channel: { ...channelStubs(), sendCard: vi.fn().mockResolvedValue('om_card') },
      chatId: 'chat-a', scope: 'chat-a', othersRead: false, task: () => ({ cwd: '/w' }),
    })({ id: 'call', sessionId: 's', toolName: 'bash', reason: undefined, options: [], signal: controller.signal });
    controller.abort();
    await expect(decision).resolves.toMatchObject({ outcome: 'cancelled' });
    expect(approvals.pendingCount('chat-a')).toBe(0);
  });
});

describe('approvalHandlerFor', () => {
  it('uses the memory of the agent freely in a private chat and asks where others read along', async () => {
    const approvals = new ApprovalRegistry();
    const channel = channelStubs();
    const recall = { id: 'a', sessionId: 's', toolName: 'gleanit_recall', reason: undefined, options: [], risk: 'personal' as const };
    const gate = (othersRead: boolean, policy = 'ask') => approvalHandlerFor({
      approvals, channel, chatId: 'chat-a', scope: 'chat-a', othersRead, task: () => ({ cwd: '/work' }),
      permissionPolicies: { get: () => policy } as unknown as PermissionPolicyStore,
    });
    await expect(gate(false)(recall)).resolves.toEqual({ outcome: 'allowed-once' });
    expect(channel.sendCard).not.toHaveBeenCalled();
    const asked = gate(true)(recall);
    await vi.waitFor(() => expect(approvals.pendingCount('chat-a', 's')).toBe(1));
    approvals.settleSession('chat-a', 's', 'rejected');
    await expect(asked).resolves.toMatchObject({ outcome: 'rejected' });
    expect(channel.sendCard).toHaveBeenCalledOnce();
    await expect(gate(true, 'deny')(recall)).resolves.toMatchObject({ denial: { layer: 'permission-policy' } });
  });

  it('holds high-risk actions until a plan was approved, for one action or for the rest of the turn', async () => {
    const plans = new PlanApprovalRegistry();
    const approvals = new ApprovalRegistry();
    const channel = channelStubs();
    const gate = (policy: string, registry = plans) => approvalHandlerFor({
      approvals, plans: registry, channel, chatId: 'chat-a', scope: 'chat-a', othersRead: false, task: () => ({ cwd: '/work' }),
      permissionPolicies: { get: () => policy } as unknown as PermissionPolicyStore,
    });
    const edit = { id: 'a', sessionId: 's', toolName: 'edit', reason: undefined, options: [], risk: 'high' as const };
    const approve = (wholeTurn: boolean) => plans.resolve('chat-a', plans.register('chat-a', 's').id, { decision: 'approved', wholeTurn });
    const refused = { outcome: 'rejected', denial: { layer: 'plan-gate' } };

    await expect(gate('ask')(edit)).resolves.toMatchObject(refused);
    await expect(gate('allow')(edit)).resolves.toMatchObject(refused);
    await expect(gate('ask')({ ...edit, risk: 'low' })).resolves.toEqual({ outcome: 'allowed-once' });
    await expect(gate('bypass')(edit)).resolves.toEqual({ outcome: 'allowed-once' });

    approve(false);
    await expect(gate('allow')({ ...edit, sessionId: 'other' })).resolves.toMatchObject(refused);
    await expect(gate('allow')(edit)).resolves.toEqual({ outcome: 'allowed-once' });
    await expect(gate('allow')(edit)).resolves.toMatchObject(refused);

    approve(true);
    await expect(gate('allow')(edit)).resolves.toEqual({ outcome: 'allowed-once' });
    await expect(gate('allow')(edit)).resolves.toEqual({ outcome: 'allowed-once' });
    await expect(gate('deny')(edit)).resolves.toMatchObject({ denial: { layer: 'permission-policy' } });
    expect(channel.sendCard).not.toHaveBeenCalled();
    // Under `ask` the person still decides about each call of an approved plan.
    for (const registry of [plans, new PlanApprovalRegistry(false)]) {
      const outcome = gate('ask', registry)(edit);
      await vi.waitFor(() => expect(approvals.pendingCount('chat-a', 's')).toBe(1));
      approvals.settleSession('chat-a', 's', 'allowed-once');
      await expect(outcome).resolves.toEqual({ outcome: 'allowed-once' });
    }
    expect(channel.sendCard).toHaveBeenCalledTimes(2);

    plans.settleSession('chat-a', 's');
    await expect(gate('allow')(edit)).resolves.toMatchObject(refused);
  });

  it('auto-allows or rejects without a card according to the persisted scope policy', async () => {
    const sendCard = vi.fn();
    const sendMarkdown = vi.fn().mockResolvedValue(undefined);
    const request = {
      id: 'call-1', sessionId: 's1', toolName: 'bash', reason: 'test', options: [],
    };
    const allow = approvalHandlerFor({
      task: () => ({ cwd: '/work/shop' }),
      othersRead: false,
      approvals: new ApprovalRegistry(), channel: { ...channelStubs(), sendCard, sendMarkdown }, chatId: 'chat-a', scope: 'chat-a',
      permissionPolicies: { get: () => 'allow' } as unknown as PermissionPolicyStore,
    });
    await expect(allow(request)).resolves.toMatchObject({ outcome: 'allowed-once' });
    const deny = approvalHandlerFor({
      task: () => ({ cwd: '/work/shop' }),
      othersRead: false,
      approvals: new ApprovalRegistry(), channel: { ...channelStubs(), sendCard, sendMarkdown }, chatId: 'chat-a', scope: 'chat-a',
      permissionPolicies: { get: () => 'deny' } as unknown as PermissionPolicyStore,
    });
    await expect(deny(request)).resolves.toMatchObject({ outcome: 'rejected' });
    expect(sendCard).not.toHaveBeenCalled();
    expect(sendMarkdown).toHaveBeenCalledWith('chat-a', expect.stringMatching(/shop[\s\S]*没有执行/u), undefined);
  });

  it('renders an approval card and resolves through the registry', async () => {
    const approvals = new ApprovalRegistry();
    const sendCard = vi.fn().mockResolvedValue(undefined);
    const cancelReminder = vi.fn();
    const onApprovalWaiting = vi.fn(() => cancelReminder);
    const handler = approvalHandlerFor({
      task: () => ({ cwd: '/work/shop' }),
      othersRead: false,
      approvals,
      channel: { ...channelStubs(), sendCard },
      chatId: 'chat-a',
      scope: 'chat-a',
      onApprovalWaiting,
    });
    const outcome = handler({
      id: 'call-1',
      sessionId: 's1',
      toolName: 'bash',
      reason: 'run tests',
      options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }],
    });
    expect(sendCard).toHaveBeenCalledWith(
      'chat-a', expect.objectContaining({ schema: '2.0' }), undefined,
    );
    const id = /"cmd":"approve","id":"([^"]+)"/u.exec(
      JSON.stringify(sendCard.mock.calls[0]?.[1]),
    )?.[1];
    expect(id).toBeTruthy();
    expect(approvals.resolve('chat-a', id!, 'allowed-once')).toBe(true);
    await expect(outcome).resolves.toMatchObject({ outcome: 'allowed-once' });
    expect(onApprovalWaiting).toHaveBeenCalledWith('chat-a', 'bash', { cwd: '/work/shop' });
    expect(cancelReminder).toHaveBeenCalledOnce();
  });

  it('keeps identical upstream call ids distinct across concurrent sessions', async () => {
    const approvals = new ApprovalRegistry();
    const cards: object[] = [];
    const sendCard = vi.fn(async (_chatId: string, card: object) => {
      cards.push(card);
      return undefined;
    });
    const first = approvalHandlerFor({
      task: () => ({ cwd: '/work/shop' }),
      othersRead: false,
      approvals, channel: { ...channelStubs(), sendCard }, chatId: 'chat-a', scope: 'chat-a', ownerOf: () => 'run-a',
    })({
      id: 'same-call', sessionId: 's-a', toolName: 'bash', reason: 'A',
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    });
    const second = approvalHandlerFor({
      task: () => ({ cwd: '/work/shop' }),
      othersRead: false,
      approvals, channel: { ...channelStubs(), sendCard }, chatId: 'chat-a', scope: 'chat-a', ownerOf: () => 'run-b',
    })({
      id: 'same-call', sessionId: 's-b', toolName: 'bash', reason: 'B',
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    });
    const ids = cards.map((card) => /"cmd":"approve","id":"([^"]+)"/u.exec(JSON.stringify(card))?.[1]);
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
    approvals.resolve('chat-a', ids[0]!, 'allowed-once');
    approvals.resolve('chat-a', ids[1]!, 'rejected');
    await expect(first).resolves.toMatchObject({ outcome: 'allowed-once' });
    await expect(second).resolves.toMatchObject({ outcome: 'rejected' });
  });

  it('fails closed when no registry or card channel exists', async () => {
    const handler = approvalHandlerFor({
      task: () => ({ cwd: '/work/shop' }),
      othersRead: false,
      approvals: undefined,
      channel: { ...channelStubs(),},
      chatId: 'chat-a',
      scope: 'chat-a',
    });
    await expect(
      handler({
        id: 'call-1',
        sessionId: undefined,
        toolName: 'bash',
        reason: undefined,
        options: [],
      }),
    ).resolves.toMatchObject({ outcome: 'cancelled' });
  });
});

describe('questionHandlerFor', () => {
  it('binds the sent card message id so a text reply can resolve the exact question', async () => {
    const questions = new QuestionRegistry();
    const sendCard = vi.fn().mockResolvedValue('question-card-message');
    const handler = questionHandlerFor({
      questions,
      channel: { ...channelStubs(), sendCard },
      chatId: 'chat-a',
      scope: 'chat-a',
      sendOptions: { replyTo: 'om-source', threadId: 'thread-a' },
    });

    const answer = handler({ id: '', task: { cwd: '/work/shop' }, kind: 'text', question: 'Why?' });
    await vi.waitFor(() => {
      expect(questions.pendingForMessage('question-card-message')).toBeDefined();
    });
    const pending = questions.pendingForMessage('question-card-message');
    expect(pending?.input.question).toBe('Why?');
    expect(sendCard).toHaveBeenCalledWith(
      'chat-a',
      expect.any(Object),
      { replyTo: 'om-source', threadId: 'thread-a' },
    );
    expect(questions.resolve('chat-a', pending!.id, 'Because')).toBe(true);
    await expect(answer).resolves.toBe('Because');
  });

  it('cancels only its own question when sending its card fails', async () => {
    const questions = new QuestionRegistry();
    const other = questions.register('chat-a', { kind: 'text', question: 'Other?' });
    questions.bindMessage('chat-a', other.id, 'other-card');
    const handler = questionHandlerFor({
      questions,
      channel: { ...channelStubs(), sendCard: vi.fn().mockRejectedValue(new Error('send failed')) },
      chatId: 'chat-a',
      scope: 'chat-a',
    });

    await expect(handler({ id: '', task: { cwd: '/work/shop' }, kind: 'text', question: 'Why?' })).resolves.toBeUndefined();
    expect(questions.pendingForMessage('other-card')?.id).toBe(other.id);
    questions.resolve('chat-a', other.id, 'answer');
    await expect(other.promise).resolves.toBe('answer');
  });
});

describe('interim text bubbles', () => {
  function makeGenAdapter(events: AgentEvent[]): AgentAdapter {
    return {
      ...agentStub(),
      run(): AgentRun {
        return {
          runId: 'run-interim',
          events: (async function* () {
            yield* events;
          })(),
          stop: vi.fn().mockResolvedValue(undefined),
          waitForExit: async () => true,
          steer: async () => undefined,
        };
      },
    };
  }

  function baseInput(
    scope: string,
    events: AgentEvent[],
    channel: StreamingChannel,
  ): Parameters<typeof runAgentBatch>[0] {
    return {
      scope,
      chatId: scope,
      messages: ['do the work'],
      agent: agentOf(makeGenAdapter(events)),
      sessions: new SessionStore(':memory:'),
      workspaces: new WorkspaceStore(':memory:'),
      activeRuns: new ActiveRuns(),
      channel,
      defaultWorkspace: '/tmp/project',
    };
  }

  it('emits each text segment as an independent interim bubble across tool calls', async () => {
    const fake = makeChannel();
    await runAgentBatch(
      baseInput('chat-bubbles', [
        { type: 'system', sessionId: 's', cwd: '/tmp/project', model: undefined },
        { type: 'text', delta: 'I will search' },
        { type: 'tool_use', id: 't1', name: 'grep', input: {} },
        { type: 'text', delta: 'Found it' },
        { type: 'tool_use', id: 't2', name: 'edit', input: {} },
        { type: 'done', sessionId: 's', terminationReason: 'normal' },
      ], fake.channel),
    );
    // Each pre-tool segment is its own bubble; nothing is held back.
    expect(fake.messages).toEqual(['I will search', 'Found it']);
  });

  it('sends only the as-yet-unsent tail as the final answer (no duplicate)', async () => {
    const fake = makeChannel();
    await runAgentBatch(
      baseInput('chat-tail', [
        { type: 'system', sessionId: 's', cwd: '/tmp/project', model: undefined },
        { type: 'text', delta: 'Hello ' },
        { type: 'text', delta: 'world' },
        { type: 'tool_use', id: 't1', name: 'grep', input: {} },
        { type: 'text', delta: ' Done' },
        { type: 'done', sessionId: 's', terminationReason: 'normal' },
      ], fake.channel),
    );
    // "Hello world" was flushed as an interim bubble; the final answer is only
    // the remaining "Done" — never a re-send of the whole output.
    expect(fake.messages).toEqual(['Hello world', 'Done']);
  });

  it('keeps a single uninterrupted answer as one final bubble', async () => {
    const fake = makeChannel();
    await runAgentBatch(
      baseInput('chat-answer', [
        { type: 'system', sessionId: 's', cwd: '/tmp/project', model: undefined },
        { type: 'text', delta: 'The answer.' },
        { type: 'done', sessionId: 's', terminationReason: 'normal' },
      ], fake.channel),
    );
    // No message boundary and no stream pause -> exactly one final bubble.
    expect(fake.messages).toEqual(['The answer.']);
  });

});

describe('IdleWatchdog', () => {
  it('applies a changed timeout to a task that is already quiet', async () => {
    vi.useFakeTimers();
    try {
      let timeoutMs = 0;
      const watchdog = new IdleWatchdog(() => timeoutMs);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(watchdog.expired).toBe(false);
      timeoutMs = 5 * 60_000;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(watchdog.expired).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
