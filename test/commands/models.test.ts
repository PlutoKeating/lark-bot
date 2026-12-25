import { describe, expect, it, vi } from 'vitest';
import { ModelStore } from '../../src/bot/model-store.js';
import { WizardStore } from '../../src/bot/wizard-store.js';
import { ConcurrencyStore } from '../../src/bot/concurrency-store.js';
import { RetentionStore } from '../../src/bot/retention-store.js';
import { RoleStore } from '../../src/bot/role-store.js';
import { ScopeDirectory } from '../../src/bridge/scope-directory.js';
import type { AccessManager } from '../../src/config/access-manager.js';
import { modelsOf } from '../fixtures/agent.js';
import type { CommandChannel, CommandContext } from '../../src/commands/index.js';
import { handleModel } from '../../src/commands/models.js';

function adminAccess(): AccessManager {
  return {
    snapshot: () => ({ admins: ['ou_admin'] }),
    isAdmin: (id: string | undefined) => id === 'ou_admin',
  } as unknown as AccessManager;
}

function makeContext(): CommandContext {
  return {
    scope: 'chat-a',
    chatId: 'chat-a',
    messageId: 'msg-1',
    threadId: undefined,
    chatMode: 'p2p',
    sessions: {} as CommandContext['sessions'],
    workspaces: {} as CommandContext['workspaces'],
    activeRuns: {} as CommandContext['activeRuns'],
    runPolicies: {} as CommandContext['runPolicies'],
    concurrencyStore: new ConcurrencyStore(),
    defaultScopeConcurrency: 2,
    retentionStore: new RetentionStore(),
    roleStore: new RoleStore(':memory:'),
    scopeDirectory: new ScopeDirectory(':memory:'),
    archiver: {
      archive: vi.fn(),
      list: vi.fn().mockResolvedValue([]),
      prune: vi.fn().mockResolvedValue(0),
    } as unknown as CommandContext['archiver'],
    defaultRetention: 40,
    archiveMax: 50,
    archiveMaxAgeDays: 90,
    approvals: undefined,
    questions: undefined,
    densityStore: undefined,
    models: new ModelStore(),
    wizardStore: new WizardStore(),
    modelDirectory: modelsOf(),
    defaultRunTimeoutMs: 300_000,
    resolveDefaultModel: async () => 'alpha/fast',
    setDefaultModel: vi.fn(async () => {}), chosenDefaultModel: () => undefined,
    senderId: undefined,
    accessManager: adminAccess(),
    channel: {
      sendMarkdown: vi.fn().mockResolvedValue(undefined),
    } as unknown as CommandChannel,
    defaultWorkspace: '/tmp/default',
  };
}

function lastReply(ctx: CommandContext): string {
  const calls = (ctx.channel.sendMarkdown as ReturnType<typeof vi.fn>).mock.calls;
  const last = calls[calls.length - 1]?.[1] as string;
  return last ?? '';
}

describe('/model', () => {
  it('switches this conversation, and goes back to the default', async () => {
    const ctx = makeContext();
    await handleModel('use strong', ctx);
    expect(ctx.models.get('chat-a')).toBe('alpha/strong');
    expect(lastReply(ctx)).toContain('已切换到 Strong');

    await handleModel('reset', ctx);
    expect(ctx.models.get('chat-a')).toBeUndefined();
    expect(lastReply(ctx)).toContain('已恢复默认模型 Fast');
  });

  it('accepts provider/model and refuses what the agent does not have', async () => {
    const ctx = makeContext();
    await handleModel('use gateway/model-a', ctx);
    expect(ctx.models.get('chat-a')).toBe('gateway/model-a');
    await handleModel('use missing', ctx);
    expect(ctx.models.get('chat-a')).toBe('gateway/model-a');
    expect(lastReply(ctx)).toContain('没有找到模型 `missing`');
  });

  it('lets only administrators set the default', async () => {
    const ctx = makeContext();
    await handleModel('default strong', ctx);
    expect(lastReply(ctx)).toContain('仅管理员');
    expect(ctx.setDefaultModel).not.toHaveBeenCalled();

    ctx.senderId = 'ou_admin';
    await handleModel('default strong', ctx);
    expect(ctx.setDefaultModel).toHaveBeenCalledWith('alpha/strong');
    expect(lastReply(ctx)).toContain('默认模型已设为 Strong');
  });

  it('shows how to use it when the words make no sense', async () => {
    const ctx = makeContext();
    await handleModel('add something', ctx);
    expect(lastReply(ctx)).toContain('用法');
  });
});
