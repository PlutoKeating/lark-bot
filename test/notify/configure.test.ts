import { DensityStore } from '../../src/bot/density-store.js';
import { describe, expect, it, vi } from 'vitest';
import { ActiveRuns } from '../../src/bot/active-runs.js';
import { ApprovalRegistry } from '../../src/bot/approvals.js';
import { ConcurrencyStore } from '../../src/bot/concurrency-store.js';
import { PermissionControl } from '../../src/bot/permission-control.js';
import { PermissionPolicyStore, type PermissionPolicy } from '../../src/bot/permission-policy-store.js';
import { RoleStore } from '../../src/bot/role-store.js';
import { RunningTasks } from '../../src/bot/running-tasks.js';
import { RunPolicyStore } from '../../src/bot/run-policy.js';
import { ScopeDirectory } from '../../src/bridge/scope-directory.js';
import type { CommandContext } from '../../src/commands/index.js';
import { buildConfigureHandler } from '../../src/notify/configure-handler.js';
import { SessionStore } from '../../src/session/store.js';
import { WorkspaceStore } from '../../src/workspace/store.js';
import { agentStub, hubOf, withAgent } from '../fixtures/agent.js';
import { channelStubs } from '../fixtures/channel.js';

const SCOPE = 'chat-a';
const SESSION = 'session-1';

async function setup(policy: PermissionPolicy) {
  const sessions = new SessionStore(':memory:');
  sessions.set(SCOPE, 'test', SESSION, '/tmp/project');
  const scopeDirectory = new ScopeDirectory(':memory:');
  scopeDirectory.register(SCOPE, SCOPE, undefined, 'p2p', 'msg-1');
  const activeRuns = new ActiveRuns();
  activeRuns.set(SCOPE, { runId: 'run', workspaceCwd: '/tmp/project', sessionId: () => SESSION, stop: vi.fn() });
  const approvals = new ApprovalRegistry();
  const store = new PermissionPolicyStore(':memory:');
  await store.set(SCOPE, policy);
  const permissions = new PermissionControl({
    store, activeRuns, approvals, agents: hubOf(),
  });
  const channel = channelStubs();
  const working = withAgent(agentStub({
    listModels: async () => ({ providers: [{ id: 'p', displayName: 'P', models: [{ id: 'standard' }, { id: 'large' }] }], default: { provider: 'p', model: 'standard' } }),
  }));
  const { models } = working.agent;
  const densityStore = new DensityStore();
  const applyModel = vi.fn(async (): Promise<string | undefined> => undefined);
  const senders: Array<string | undefined> = [];
  const workspaces = new WorkspaceStore(':memory:');
  const handler = buildConfigureHandler({
    sessions, tasks: new RunningTasks(activeRuns, sessions), scopeDirectory, approvals, permissionPolicies: store, activeRuns, channel, applyModel,
    actorForSession: () => 'starter',
    commandContext: (scope, senderId) => {
      senders.push(senderId);
      return {
        scope, senderId, chatId: SCOPE, messageId: 'msg-1', threadId: undefined, chatMode: 'p2p',
        sessions, workspaces, activeRuns, scopeDirectory, approvals, permissions, ...working, densityStore, channel,
        runPolicies: new RunPolicyStore(),
        concurrencyStore: new ConcurrencyStore(),
        roleStore: new RoleStore(':memory:'),
        defaultScopeConcurrency: 1,
        defaultRunTimeoutMs: 0,
        resolveDefaultModel: async () => 'p/standard',
        defaultWorkspace: '/tmp/project',
        accessManager: { isAdmin: (id: string | undefined) => id === 'admin' },
      } as unknown as CommandContext;
    },
  });
  const configure = (commands?: string[], signal?: AbortSignal) => handler({
    sessionId: SESSION, description: '换个更强的模型', ...(commands ? { commands } : {}),
  }, signal);
  /** Press a button on the request card. */
  const press = async (outcome: 'allowed-once' | 'rejected', actorId: string): Promise<string> => {
    await vi.waitFor(() => expect(channel.sendCard).toHaveBeenCalled());
    const card = JSON.stringify(vi.mocked(channel.sendCard).mock.calls[0]![1]);
    const id = /"id":"(configure-[^"]+)"/u.exec(card)![1]!;
    expect(approvals.resolve(SCOPE, id, outcome, actorId)).toBe(true);
    return card;
  };
  return { configure, press, channel, models, densityStore, permissions, activeRuns, approvals, applyModel, senders, sessions };
}

describe('lark_configure', () => {
  it('asks first, then runs every command as the person who approved', async () => {
    const t = await setup('ask');
    t.applyModel.mockResolvedValue('p/large');
    const result = t.configure(['/model use p/large', '/density detailed']);
    const card = await t.press('allowed-once', 'admin');
    expect(card).toContain('换个更强的模型');
    expect(card).toContain('/model use p/large');
    expect(card).toContain('步骤详情');
    expect(t.models.get(SCOPE)).toBeUndefined();
    const { ok, result: text } = await result;
    expect(ok).toBe(true);
    expect(text).toContain('This turn continues with p/large');
    expect(t.models.get(SCOPE)).toBe('p/large');
    expect(t.densityStore.get(SCOPE)).toBe('detailed');
    expect(t.senders).toEqual(['admin']);
    expect(t.channel.updateCard).toHaveBeenCalledOnce();
    expect(t.channel.sendMarkdown).not.toHaveBeenCalled();
  });

  it('changes nothing when the person declines', async () => {
    const t = await setup('ask');
    const result = t.configure(['/model use p/large']);
    await t.press('rejected', 'admin');
    expect((await result).result).toContain('declined');
    expect(t.models.get(SCOPE)).toBeUndefined();
  });

  it('withdraws the request when the tool call is aborted', async () => {
    const t = await setup('ask');
    const controller = new AbortController();
    const result = t.configure(['/density detailed'], controller.signal);
    await vi.waitFor(() => expect(t.channel.sendCard).toHaveBeenCalled());
    controller.abort();
    expect((await result).ok).toBe(false);
    expect(t.densityStore.get(SCOPE)).toBe('standard');
  });

  it('never asks under bypass, and still lets only admins change permissions', async () => {
    const t = await setup('bypass');
    const { result } = await t.configure(['/density compact', '/permission ask']);
    expect(t.channel.sendCard).not.toHaveBeenCalled();
    expect(t.densityStore.get(SCOPE)).toBe('compact');
    expect(result).toContain('仅管理员');
    expect(t.permissions.get(SCOPE)).toBe('bypass');
    expect(t.senders).toEqual(['starter']);
  });

  it('asks under allow only for what decides access', async () => {
    const t = await setup('allow');
    await t.configure(['/density compact']);
    expect(t.channel.sendCard).not.toHaveBeenCalled();
    const result = t.configure(['/permission bypass']);
    await t.press('allowed-once', 'admin');
    await result;
    expect(t.permissions.get(SCOPE)).toBe('bypass');
  });

  it('asks no more once the rest of the turn is allowed, except for what decides access', async () => {
    const t = await setup('ask');
    void t.approvals.register(SCOPE, { id: 'call', sessionId: undefined, toolName: 'bash', reason: '', options: [] }, 'run');
    t.approvals.allowRest(SCOPE, 'call', 'starter');
    expect((await t.configure(['/density detailed'])).ok).toBe(true);
    expect(t.channel.sendCard).not.toHaveBeenCalled();
    expect(t.densityStore.get(SCOPE)).toBe('detailed');

    const guarded = t.configure(['/permission bypass']);
    await t.press('rejected', 'admin');
    expect((await guarded).result).toContain('declined');
    expect(t.permissions.get(SCOPE)).toBe('ask');
  });

  it('does not take switching to allow as consent for more access', async () => {
    const t = await setup('ask');
    const access = t.configure(['/permission bypass']);
    const effort = t.configure(['/density detailed']);
    await vi.waitFor(() => expect(t.approvals.pendingCount(SCOPE)).toBe(2));
    await t.permissions.set(SCOPE, 'allow');
    await effort;
    expect(t.approvals.pendingCount(SCOPE)).toBe(1);
    await t.permissions.set(SCOPE, 'bypass');
    expect((await access).ok).toBe(true);
  });

  it('refuses changes under deny but still reads', async () => {
    const t = await setup('deny');
    expect(await t.configure(['/density detailed'])).toMatchObject({ ok: false, error: expect.stringContaining('deny') });
    expect((await t.configure(['/timeout'])).ok).toBe(true);
    expect(t.densityStore.get(SCOPE)).toBe('standard');
  });

  it('starts a new session only after the turn that asked for it', async () => {
    const t = await setup('bypass');
    const { result } = await t.configure(['/new']);
    expect(result).toContain('when this turn ends');
    expect(t.sessions.getRaw(SCOPE, '/tmp/project')?.sessionId).toBe(SESSION);
    t.activeRuns.delete(SCOPE, 'run');
    await vi.waitFor(() => expect(t.sessions.getRaw(SCOPE, '/tmp/project')?.sessionId).toBeUndefined());
    await vi.waitFor(() => expect(t.channel.sendMarkdown).toHaveBeenCalled());
  });

  it('keeps the order of commands that follow a session switch', async () => {
    const t = await setup('bypass');
    await t.configure(['/density compact', '/new', '/density detailed']);
    expect(t.densityStore.get(SCOPE)).toBe('compact');
    t.activeRuns.delete(SCOPE, 'run');
    await vi.waitFor(() => expect(t.densityStore.get(SCOPE)).toBe('detailed'));
    expect(t.sessions.getRaw(SCOPE, '/tmp/project')?.sessionId).toBeUndefined();
  });

  it('drops the waiting switch when somebody stops the turn', async () => {
    const t = await setup('bypass');
    await t.configure(['/new']);
    await t.activeRuns.interrupt(SCOPE);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    expect(t.sessions.getRaw(SCOPE, '/tmp/project')?.sessionId).toBe(SESSION);
  });

  it('reports saved settings when the running turn cannot switch models', async () => {
    const t = await setup('bypass');
    t.applyModel.mockRejectedValue(new Error('process is gone'));
    expect(await t.configure(['/density detailed'])).toMatchObject({ ok: true, result: expect.stringContaining('process is gone') });
    expect(t.densityStore.get(SCOPE)).toBe('detailed');
  });

  it('runs nothing when one command is not available', async () => {
    const t = await setup('bypass');
    expect(await t.configure(['/density detailed', '/stop'])).toMatchObject({ ok: false, error: expect.stringContaining('/stop') });
    expect(t.densityStore.get(SCOPE)).toBe('standard');
  });

  it('describes settings, choices and commands', async () => {
    const t = await setup('ask');
    const { result } = await t.configure();
    expect(result).toContain('permission: ask');
    expect(result).toContain('models of test: p/standard, p/large');
    expect(result).toContain('/density');
    expect(result).not.toContain('/stop');
  });
});
