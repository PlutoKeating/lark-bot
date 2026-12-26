import { describe, expect, it, vi } from 'vitest';
import { ConcurrencyStore } from '../../src/bot/concurrency-store.js';
import { RetentionStore } from '../../src/bot/retention-store.js';
import { RoleStore } from '../../src/bot/role-store.js';
import { ScopeDirectory } from '../../src/bridge/scope-directory.js';
import type { AccessManager } from '../../src/config/access-manager.js';
import type { ModelListing } from '../../src/adapters/types.js';
import { agentStub, LISTING, withAgent } from '../fixtures/agent.js';
import type { CommandChannel, CommandContext } from '../../src/commands/index.js';
import { handleModel, handleModelAction } from '../../src/commands/models.js';

function adminAccess(): AccessManager {
  return {
    snapshot: () => ({ admins: ['ou_admin'] }),
    isAdmin: (id: string | undefined) => id === 'ou_admin',
  } as unknown as AccessManager;
}

async function withContext(
  run: (ctx: CommandContext) => Promise<void>,
  listing: ModelListing = LISTING,
): Promise<void> {
  const who = withAgent(agentStub({ listModels: async () => listing }));
  const ctx: CommandContext = {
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
    ...who,
    defaultRunTimeoutMs: 300_000,
    resolveDefaultModel: async () => who.agent.models.default() ?? 'alpha/fast',
    senderId: undefined,
    accessManager: adminAccess(),
    channel: {
      sendMarkdown: vi.fn().mockResolvedValue(undefined),
      sendCard: vi.fn().mockResolvedValue('om_card'),
      updateCard: vi.fn().mockResolvedValue(undefined),
    } as unknown as CommandChannel,
    defaultWorkspace: '/tmp/default',
  };
  await run(ctx);
}

function lastReply(ctx: CommandContext): string {
  const calls = (ctx.channel.sendMarkdown as ReturnType<typeof vi.fn>).mock.calls;
  const last = calls[calls.length - 1]?.[1] as string;
  return last ?? '';
}

const lastCard = (ctx: CommandContext): string => JSON.stringify(vi.mocked(ctx.channel.updateCard).mock.lastCall?.[1]);

describe('/model', () => {
  it('switches this conversation and goes back to the default', async () => {
    await withContext(async (ctx) => {
      await handleModel('use strong', ctx);
      expect(ctx.agent.models.get('chat-a')).toBe('alpha/strong');
      expect(lastReply(ctx)).toContain('已切换到 `alpha/strong`');
      await handleModel('use gateway/model-a', ctx);
      expect(ctx.agent.models.get('chat-a')).toBe('gateway/model-a');
      await handleModel('use nothing', ctx);
      expect(lastReply(ctx)).toContain('未找到模型');
      await handleModel('reset', ctx);
      expect(ctx.agent.models.get('chat-a')).toBeUndefined();
      expect(lastReply(ctx)).toContain('已恢复默认模型 `alpha/fast`');
    });
  });

  it('lets only admins set the default', async () => {
    await withContext(async (ctx) => {
      await handleModel('default strong', ctx);
      expect(lastReply(ctx)).toContain('仅管理员');
      expect(await handleModelAction(ctx, 'om', { agent: 'test', action: 'default' }, { option: 'alpha/strong' })).toMatchObject({ zh: expect.stringContaining('仅管理员') });
      expect(ctx.agent.models.default()).toBeUndefined();
      ctx.senderId = 'ou_admin';
      await handleModel('default strong', ctx);
      expect(ctx.agent.models.default()).toBe('alpha/strong');
    });
  });

  it('says what to do when the agent offers nothing or cannot answer', async () => {
    await withContext(async (ctx) => {
      await handleModel('', ctx);
      expect(JSON.stringify(vi.mocked(ctx.channel.sendCard).mock.lastCall)).toContain('在电脑上打开 Test Agent 登录');
    }, { providers: [] });
    await withContext(async (ctx) => {
      ctx.agent.catalog.listing = async () => { throw new Error('exited with code 1'); };
      await handleModel('', ctx);
      expect(lastReply(ctx)).toContain('exited with code 1');
    });
  });

  it('narrows a long list down with a few letters', async () => {
    const models = Array.from({ length: 200 }, (_, index) => ({ id: `model-${String(index)}` }));
    await withContext(async (ctx) => {
      await handleModel('', ctx);
      expect(JSON.stringify(vi.mocked(ctx.channel.sendCard).mock.lastCall)).toContain('查找模型（共 200 个）');
      const find = (letters?: string) => handleModelAction(ctx, 'om', { agent: 'test', action: letters === undefined ? 'find' : 'search', purpose: 'use' }, { letters });
      await find();
      expect(lastCard(ctx)).toContain('"name":"letters"');
      await find('zzz');
      expect(lastCard(ctx)).toContain('没有匹配的模型');
      await find('model');
      expect(lastCard(ctx)).toContain('找到 200 个，这里是前 60 个');
      expect(lastCard(ctx)).toContain('"name":"letters"');
      await find('MODEL-19');
      expect(lastCard(ctx)).toContain('many/model-199');
      expect(await handleModelAction(ctx, 'om', { agent: 'test', action: 'use' }, { option: 'many/model-199' })).toMatchObject({ zh: expect.stringContaining('many/model-199') });
      expect(ctx.agent.models.get('chat-a')).toBe('many/model-199');
      // What is in use stays in the list, however long that is.
      expect(lastCard(ctx)).toContain('"initial_option":"many/model-199"');
    }, { providers: [{ id: 'many', displayName: 'Many', models }] });
  });

  it('does not take a tap on the card of another agent for one on its own models', async () => {
    await withContext(async (ctx) => {
      expect(await handleModelAction(ctx, 'om', { agent: 'other', action: 'use' }, { option: 'alpha/strong' }))
        .toMatchObject({ zh: expect.stringContaining('请重新选') });
      expect(ctx.agent.models.get('chat-a')).toBeUndefined();
      expect(lastCard(ctx)).toContain('切换模型');
    });
  });

  it('confirms a choice even when the next card cannot be made', async () => {
    await withContext(async (ctx) => {
      ctx.agent.catalog.listing = async () => { throw new Error('offline'); };
      expect(await handleModelAction(ctx, 'om', { agent: 'test', action: 'reset' }, {})).toMatchObject({ zh: expect.stringContaining('已恢复默认模型') });
      await expect(handleModelAction(ctx, 'om', { agent: 'test', action: 'show' }, {})).rejects.toThrow('offline');
    });
  });

  it('shows the next card below when the tapped one is gone', async () => {
    await withContext(async (ctx) => {
      vi.mocked(ctx.channel.updateCard).mockRejectedValue(new Error('recalled'));
      await handleModelAction(ctx, 'om', { agent: 'test', action: 'reset' }, {});
      expect(ctx.channel.sendCard).toHaveBeenCalled();
    });
  });
});
