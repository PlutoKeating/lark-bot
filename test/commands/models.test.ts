import { describe, expect, it, vi } from 'vitest';
import { WizardStore } from '../../src/bot/wizard-store.js';
import { ConcurrencyStore } from '../../src/bot/concurrency-store.js';
import { RetentionStore } from '../../src/bot/retention-store.js';
import { RoleStore } from '../../src/bot/role-store.js';
import { ScopeDirectory } from '../../src/bridge/scope-directory.js';
import type { AccessManager } from '../../src/config/access-manager.js';
import { agentStub, withAgent } from '../fixtures/agent.js';
import { CATALOG, FakeOpenCode } from '../fixtures/opencode-providers.js';
import type { CommandChannel, CommandContext } from '../../src/commands/index.js';
import { handleKey, handleModel, handleProvider } from '../../src/commands/models.js';

function adminAccess(): AccessManager {
  return {
    snapshot: () => ({ admins: ['ou_admin'] }),
    isAdmin: (id: string | undefined) => id === 'ou_admin',
  } as unknown as AccessManager;
}

async function withContext(
  run: (ctx: CommandContext, opencode: FakeOpenCode) => Promise<void>,
  overrides: { senderId?: string } = {},
): Promise<void> {
  const opencode = new FakeOpenCode({ ...CATALOG, gateway: { name: 'Gateway', models: ['shared'] } }, { keys: ['deepseek', 'gateway'] });
  const who = withAgent(agentStub({ providers: opencode.providers }));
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
    wizardStore: new WizardStore(),
    defaultRunTimeoutMs: 300_000,
    resolveDefaultModel: async () => who.agent.models.default() ?? 'deepseek/deepseek-v4-flash',
    senderId: overrides.senderId,
    accessManager: adminAccess(),
    channel: {
      sendMarkdown: vi.fn().mockResolvedValue(undefined),
    } as unknown as CommandChannel,
    defaultWorkspace: '/tmp/default',
  };
  try {
    await run(ctx, opencode);
  } finally {
    opencode.dispose();
  }
}

function lastReply(ctx: CommandContext): string {
  const calls = (ctx.channel.sendMarkdown as ReturnType<typeof vi.fn>).mock.calls;
  const last = calls[calls.length - 1]?.[1] as string;
  return last ?? '';
}

describe('model slash commands', () => {
  it('/model use hot-switches the scope override and /model reset clears it', async () => {
    await withContext(async (ctx) => {
      await handleModel('use deepseek-v4-pro', ctx);
      expect(ctx.agent.models.get('chat-a')).toBe('deepseek/deepseek-v4-pro');
      expect(lastReply(ctx)).toContain('已热切换');

      await handleModel('reset', ctx);
      expect(ctx.agent.models.get('chat-a')).toBeUndefined();
      expect(lastReply(ctx)).toContain('已清除');
    });
  });

  it('/model use accepts an explicit provider/model route', async () => {
    await withContext(async (ctx) => {
      await handleModel('use gateway/shared', ctx);
      expect(ctx.agent.models.get('chat-a')).toBe('gateway/shared');
      expect(lastReply(ctx)).toContain('gateway/shared');
    });
  });

  it('/model default requires admin and changes the default of the agent as well', async () => {
    await withContext(async (ctx, opencode) => {
      await handleModel('default deepseek-v4-pro', ctx);
      expect(lastReply(ctx)).toContain('仅管理员');

      ctx.senderId = 'ou_admin';
      await handleModel('default deepseek-v4-pro', ctx);
      expect(lastReply(ctx)).toContain('已设默认模型');
      expect(ctx.agent.models.default()).toBe('deepseek/deepseek-v4-pro');
      expect(opencode.config.defaultModel()).toBe('deepseek/deepseek-v4-pro');
    });
  });

  it('/key set requires admin, rejects chat values, and opens the secure form', async () => {
    await withContext(async (ctx) => {
      await handleKey('set MY_KEY secret', ctx);
      expect(lastReply(ctx)).toContain('仅管理员');

      ctx.senderId = 'ou_admin';
      await handleKey('set MY_KEY sk-123', ctx);
      expect(lastReply(ctx)).toContain('不会被读取或保存');
      const request = vi.fn().mockResolvedValue({ saved: Promise.resolve(false) });
      ctx.secretService = { request, configured: vi.fn(), remove: vi.fn() };
      await handleKey('set MY_KEY', ctx);
      expect(request).toHaveBeenCalledWith(expect.objectContaining({ target: 'credential', agent: 'test', reference: 'MY_KEY', ownerId: 'ou_admin' }));
      expect(lastReply(ctx)).not.toContain('sk-123');
    });
  });

  it('/provider add validates input and /model add routes to deepseek', async () => {
    await withContext(async (ctx, opencode) => {
      ctx.senderId = 'ou_admin';
      await handleProvider('add bad-gateway --api openai-completions --base-url https://g.example/v1', ctx);
      expect(lastReply(ctx)).toContain('--model');

      await handleModel('add deepseek deepseek-r1 --name DeepSeek-R1', ctx);
      const written = () => opencode.config.providers().get('deepseek')?.models;
      expect(written()).toEqual({ 'deepseek-r1': { name: 'DeepSeek-R1', capabilities: { tools: true, input: ['text'], output: ['text'] } } });
      expect(lastReply(ctx)).toContain('已保存模型');

      await handleModel(
        'add deepseek custom-vision --input-modalities text,image',
        ctx,
      );
      expect(written()).toMatchObject({ 'custom-vision': { capabilities: { input: ['text', 'image'] } } });
    });
  });

  it('/provider add says under which reference the key goes', async () => {
    await withContext(async (ctx) => {
      ctx.senderId = 'ou_admin';
      await handleProvider(
        'add kingapi --api openai-completions --base-url https://www.kingapi.xyz --model doubao-seed-2-0-lite-260428',
        ctx,
      );
      expect(lastReply(ctx)).toContain('`/key set kingapi`');
    });
  });

  it('/key set delegates provider credential collection to the safe seam', async () => {
    await withContext(async (ctx) => {
      ctx.senderId = 'ou_admin';
      await handleProvider(
        'add kingapi --api openai-completions --base-url https://www.kingapi.xyz --model doubao-seed-2-0-lite-260428',
        ctx,
      );
      const request = vi.fn().mockResolvedValue({ saved: Promise.resolve(false) });
      ctx.secretService = { request, configured: vi.fn(), remove: vi.fn() };
      await handleKey('set kingapi', ctx);
      expect(request).toHaveBeenCalledWith(expect.objectContaining({ reference: 'kingapi' }));
    });
  });
});
