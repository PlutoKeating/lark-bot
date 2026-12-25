import { afterEach, describe, expect, it, vi } from 'vitest';
import { WizardStore } from '../../src/bot/wizard-store.js';
import type { AccessManager } from '../../src/config/access-manager.js';
import { agentStub, withAgent } from '../fixtures/agent.js';
import { CATALOG, FakeOpenCode, type CatalogEntry } from '../fixtures/opencode-providers.js';
import { wizardContext, type CommandChannel, type CommandContext } from '../../src/commands/index.js';
import {
  beginWizard,
  handleConfigHubAction,
  handleWizardCardAction,
  type ConfigWizardContext,
} from '../../src/commands/config-wizard.js';

interface CardCapture {
  cards: object[];
  markdowns: string[];
  sendCard: CommandChannel['sendCard'];
  sendMarkdown: CommandChannel['sendMarkdown'];
}

function fakeChannel(): CardCapture & CommandChannel {
  const cards: object[] = [];
  const markdowns: string[] = [];
  return {
    cards,
    markdowns,
    sendCard: vi.fn(async (_chatId: string, card: object) => {
      cards.push(card);
    }) as unknown as CommandChannel['sendCard'],
    sendMarkdown: vi.fn(async (_chatId: string, text: string) => {
      markdowns.push(text);
    }),
    createChat: undefined,
  } as unknown as CommandChannel & CardCapture;
}

function adminAccess(): AccessManager {
  return {
    snapshot: () => ({ admins: ['ou_admin'] }),
    isAdmin: (id: string | undefined) => id === 'ou_admin',
  } as unknown as AccessManager;
}

async function withContext(
  run: (ctx: ConfigWizardContext, opencode: FakeOpenCode, channel: CardCapture & CommandChannel) => Promise<void>,
  { catalog, keys }: { catalog?: Record<string, CatalogEntry>; keys?: string[] } = {},
): Promise<void> {
  const opencode = new FakeOpenCode(catalog ?? CATALOG, keys ? { keys } : {});
  const channel = fakeChannel();
  const { agent } = withAgent(agentStub({ providers: opencode.providers }));
  const ctx: ConfigWizardContext = {
    scope: 'chat-a',
    chatId: 'chat-a',
    senderId: 'ou_admin',
    channel,
    agent,
    accessManager: adminAccess(),
    wizards: new WizardStore(),
    resolveDefaultModel: async () => agent.models.default(),
  };
  try {
    await run(ctx, opencode, channel);
  } finally {
    opencode.dispose();
  }
}

function lastCard(channel: CardCapture): Record<string, unknown> {
  return channel.cards[channel.cards.length - 1] as Record<string, unknown>;
}

interface CardElement {
  tag?: string;
  elements?: unknown[];
  columns?: unknown[];
  actions?: unknown[];
  value?: Record<string, unknown>;
  behaviors?: Array<{ type?: string; value?: Record<string, unknown> }>;
}

/** Walk the schema-2.0 card tree and collect every button element. */
function collectButtons(elements: unknown[]): Array<{ value?: Record<string, unknown> }> {
  const buttons: Array<{ value?: Record<string, unknown> }> = [];
  for (const element of elements as CardElement[]) {
    if (element?.tag === 'button') {
      const value = element.behaviors?.find((behavior) => behavior.type === 'callback')?.value;
      buttons.push(value === undefined ? {} : { value });
    }
    if (element?.tag === 'column_set' && Array.isArray(element.columns)) {
      for (const column of element.columns as CardElement[]) {
        if (Array.isArray(column?.elements)) buttons.push(...collectButtons(column.elements));
      }
    }
    if (element?.tag === 'form' && Array.isArray(element.elements)) {
      buttons.push(...collectButtons(element.elements));
    }
    if (element?.tag === 'action' && Array.isArray(element.actions)) {
      buttons.push(...(element.actions as Array<{ value?: Record<string, unknown> }>));
    }
  }
  return buttons;
}

function buttonsOf(card: Record<string, unknown>): Array<{ value?: Record<string, unknown> }> {
  return collectButtons((card.body as { elements: unknown[] }).elements);
}

function wizardValue(card: Record<string, unknown>): Record<string, unknown> {
  return buttonsOf(card)[0]?.value ?? {};
}

function choose(card: Record<string, unknown>, index: number): Record<string, unknown> {
  const values = buttonsOf(card)
    .map((button) => button.value)
    .filter((value) => value?.choose !== undefined);
  return values[index] ?? {};
}

function confirmValue(card: Record<string, unknown>): Record<string, unknown> {
  return buttonsOf(card).find((button) => button.value?.confirm !== undefined)?.value ?? {};
}

function cancelValue(card: Record<string, unknown>): Record<string, unknown> {
  return buttonsOf(card).find((button) => button.value?.cancel !== undefined)?.value ?? {};
}

/** Answer a step with one of its options, by button or dropdown. */
function pick(card: Record<string, unknown>, option: string): Record<string, unknown> {
  const button = buttonsOf(card).find(({ value }) => value?.choose === option)?.value;
  return button ?? { ...cancelValue(card), cancel: undefined, select: true, option };
}

const text = (card: unknown) => JSON.stringify(card);

describe('config wizard', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** One gateway behind `https://gw.example`, which takes the key `good`. */
  async function withGateway(
    run: (ctx: ConfigWizardContext, channel: CardCapture & CommandChannel, enterKey: (key: string) => Promise<void>, opencode: FakeOpenCode) => Promise<void>,
  ): Promise<void> {
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) =>
      new Headers(init.headers).get('authorization') === 'Bearer good'
        ? Response.json({ data: [{ id: 'one' }, { id: 'two' }] })
        : new Response('', { status: 401 }));
    await withContext(async (ctx, opencode, channel) => {
      let reference = '';
      let settle: (saved: boolean) => void = () => {};
      ctx.requestSecret = vi.fn(async (ref: string) => {
        reference = ref;
        return { saved: new Promise<boolean>((resolve) => { settle = resolve; }) };
      });
      await run(ctx, channel, async (key) => {
        const [messages, cards] = [channel.markdowns.length, channel.cards.length];
        await ctx.agent.providers.setCredential(reference, key);
        settle(true);
        // The result, then the menu or the next question.
        await vi.waitFor(() => {
          expect(channel.markdowns.length).toBeGreaterThan(messages);
          expect(channel.cards.length).toBeGreaterThan(cards);
        });
      }, opencode);
    }, { keys: [] });
  }

  it('sets up a provider the agent ships with nothing but its key', async () => {
    await withGateway(async (ctx, channel, enterKey, opencode) => {
      await beginWizard(ctx, 'provider-add');
      expect(text(lastCard(channel))).toContain('OpenAI');
      await handleWizardCardAction(pick(lastCard(channel), 'openai'), undefined, ctx);
      expect(ctx.requestSecret).toHaveBeenCalledWith('openai');
      expect(ctx.wizards.get('chat-a')).toBeUndefined();
      await enterKey('good');
      expect(channel.markdowns.at(-1)).toContain('已添加 OpenAI，共 2 个模型');
      expect(channel.markdowns.at(-1)).toContain('Added OpenAI with 2 model(s)');
      expect(text(lastCard(channel))).toContain('openai/two');
      expect(opencode.config.providers().size).toBe(0);
    });
  });

  it('sets up any other address with the address and its key', async () => {
    await withGateway(async (ctx, channel, enterKey) => {
      await beginWizard(ctx, 'provider-add');
      await handleWizardCardAction(pick(lastCard(channel), 'other'), undefined, ctx);
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'https://gw.example' }, ctx);
      expect(ctx.requestSecret).toHaveBeenCalledWith('gw-example');
      await enterKey('good');
      expect(channel.markdowns.at(-1)).toContain('已添加 gw.example，共 2 个模型');
      expect(text(lastCard(channel))).toContain('gw-example/two');
    });
  });

  it('says why an address did not work, and takes model IDs for one that lists none', async () => {
    await withGateway(async (ctx, channel, enterKey, opencode) => {
      await beginWizard(ctx, 'provider-add');
      await handleWizardCardAction(pick(lastCard(channel), 'other'), undefined, ctx);
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'https://gw.example/v1' }, ctx);
      await enterKey('bad');
      expect(channel.markdowns.at(-1)).toContain('没有拉取到模型列表：HTTP 401, check the API key');
      expect(opencode.config.providers().size).toBe(0);

      await handleWizardCardAction(pick(lastCard(channel), 'openai-responses'), undefined, ctx);
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'one, three' }, ctx);
      expect(channel.markdowns.at(-1)).toContain('已添加 gw.example');
      expect(opencode.config.providers().get('gw-example')).toMatchObject({
        name: 'gw.example', package: '@ai-sdk/openai', baseURL: 'https://gw.example/v1', models: { one: {}, three: {} },
      });
    });
  });

  it('replaces the key of a provider and says at once when the new one is refused', async () => {
    await withGateway(async (ctx, channel, enterKey) => {
      await ctx.agent.providers.upsertProvider({
        id: 'mine', api: 'openai-completions', baseURL: 'https://gw.example/v1', models: [{ id: 'one' }],
      });
      await beginWizard(ctx, 'key-set');
      await handleWizardCardAction(pick(lastCard(channel), 'mine'), undefined, ctx);
      expect(ctx.requestSecret).toHaveBeenCalledWith('mine');
      await enterKey('bad');
      expect(channel.markdowns.at(-1)).toContain('没有拉取到最新模型：HTTP 401, check the API key');
      expect(channel.markdowns.join('\n')).not.toContain('bad');
    });
  });

  it('blocks non-admin users from admin flows', async () => {
    await withContext(async (ctx, _root, channel) => {
      const context = { ...ctx, senderId: 'ou_bystander' };
      await beginWizard(context, 'key-set');
      expect(channel.markdowns.join('\n')).toContain('仅管理员可执行');
      expect(context.wizards.get('chat-a')).toBeUndefined();
    });
  });

  it('stays in the topic it was started in', async () => {
    await withContext(async (ctx, _root, channel) => {
      ctx.thread = { threadId: 'omt_1', replyTo: 'om_1' };
      await handleConfigHubAction('refresh', ctx);
      expect(channel.sendCard).toHaveBeenLastCalledWith('chat-a', expect.anything(), { threadId: 'omt_1', replyTo: 'om_1' });
    });
  });

  it('cancel clears the wizard state', async () => {
    await withContext(async (ctx, _root, channel) => {
      await beginWizard(ctx, 'model-find');
      const card = lastCard(channel);
      await handleWizardCardAction(cancelValue(card), undefined, ctx);
      expect(ctx.wizards.get('chat-a')).toBeUndefined();
      expect(channel.markdowns.join('\n')).toContain('已取消');
    });
  });

  it('turns the tapped card into the next step, and reports a refused answer on it', async () => {
    await withContext(async (ctx, _root, channel) => {
      const updateCard = vi.fn().mockResolvedValue(undefined);
      ctx.channel = { ...ctx.channel, updateCard };
      ctx.cardMessageId = 'hub';
      const shown = () => updateCard.mock.calls.at(-1)![1] as Record<string, unknown>;
      await handleConfigHubAction('manage', ctx, { option: 'provider-add' });
      await handleWizardCardAction(pick(shown(), 'other'), undefined, ctx);
      const { step } = wizardValue(shown());
      await handleWizardCardAction(wizardValue(shown()), { answer: 'Not Valid' }, ctx);
      expect(wizardValue(shown()).step).toBe(step);
      expect(JSON.stringify(shown())).toContain('⚠️');
      await handleWizardCardAction(cancelValue(shown()), undefined, ctx);
      expect(JSON.stringify(shown())).toContain('已取消');
      expect(updateCard.mock.calls.every(([id]) => id === 'hub')).toBe(true);
      expect(channel.markdowns).toEqual([]);
      expect(channel.sendCard).not.toHaveBeenCalled();
    });
  });

  it('renders schema-2.0 cards without the deprecated action container', async () => {
    await withContext(async (ctx, _root, channel) => {
      await handleConfigHubAction('refresh', ctx);
      const hub = lastCard(channel);
      expect(JSON.stringify(hub)).not.toContain('"tag":"action"');

      await beginWizard(ctx, 'provider-add');
      const options = lastCard(channel);
      expect(JSON.stringify(options)).not.toContain('"tag":"action"');

      await handleWizardCardAction(pick(options, 'other'), undefined, ctx);
      const text = lastCard(channel);
      expect(JSON.stringify(text)).toContain('"tag":"form"');
      expect(JSON.stringify(text)).toContain('"form_action_type":"submit"');
      expect(JSON.stringify(text)).not.toContain('"tag":"action"');
    });
  });

  it('model-find applies the scope override without admin', async () => {
    await withContext(async (ctx, _root, channel) => {
      await beginWizard(ctx, 'model-find');
      await handleWizardCardAction(choose(lastCard(channel), 0), undefined, ctx);
      expect(ctx.agent.models.get('chat-a')).toBe('deepseek/deepseek-v4-flash');
      expect(channel.markdowns.join('\n')).toContain('已切换到');
    });
  });

  it('keeps the current step when a second tap arrives for the previous one', async () => {
    await withContext(async (ctx, _root, channel) => {
      const updateCard = vi.fn().mockResolvedValue(undefined);
      ctx.channel = { ...ctx.channel, updateCard };
      ctx.cardMessageId = 'hub';
      const shown = () => updateCard.mock.calls.at(-1)![1] as Record<string, unknown>;
      await ctx.agent.providers.setCredential('one', '1');
      await ctx.agent.providers.setCredential('two', '2');
      await beginWizard(ctx, 'key-remove');
      const first = shown();
      await handleWizardCardAction(pick(first, 'one'), undefined, ctx);
      const confirmation = shown();
      await handleWizardCardAction(choose(first, 1), undefined, ctx);
      expect(shown()).not.toBe(confirmation);
      expect(confirmValue(shown())).toMatchObject({ step: 1, confirm: true });
      expect(JSON.stringify(shown())).toContain('`one`');
      expect(ctx.wizards.get('chat-a')).toBeDefined();
      expect(channel.markdowns).toEqual([]);
    });
  });

  it('sends the result as a message when the tapped card cannot be updated', async () => {
    await withContext(async (ctx, _root, channel) => {
      await beginWizard(ctx, 'model-find');
      const card = lastCard(channel);
      ctx.channel = { ...ctx.channel, updateCard: vi.fn().mockRejectedValue(new Error('recalled')) };
      ctx.cardMessageId = 'hub';
      await handleWizardCardAction(choose(card, 0), undefined, ctx);
      expect(channel.markdowns.join('\n')).toContain('已切换到');
    });
  });

  it('model-default also changes what new sessions of the bot use', async () => {
    await withContext(async (ctx, _root, channel) => {
      ctx = wizardContext({
        ...ctx,
        wizardStore: ctx.wizards,
      } as unknown as CommandContext);
      await beginWizard(ctx, 'model-default');
      await handleWizardCardAction(choose(lastCard(channel), 0), undefined, ctx);
      expect(ctx.agent.models.default()).toBe('deepseek/deepseek-v4-flash');
      expect(channel.markdowns.join('\n')).toContain('默认模型已设为');
    });
  });

  it('hub refresh renders direct model choices, marks the current model, and offers reset', async () => {
    await withContext(async (ctx, _root, channel) => {
      await handleConfigHubAction('refresh', ctx);
      const card = lastCard(channel);
      const content = JSON.stringify(card);
      expect(content).toContain('provider-add');
      expect(content).toContain('key-set');
      expect(content).toContain('initial_option":"deepseek/deepseek-v4-flash"');
      expect(content).toContain('model-use-direct');
      expect(content).toContain('model-reset');
    });
  });

  it('warns only when the model in use cannot be used', async () => {
    await withContext(async (ctx, opencode, channel) => {
      const shown = async () => {
        await handleConfigHubAction('refresh', ctx);
        return text(lastCard(channel));
      };
      ctx.resolveDefaultModel = async () => 'openai/one';
      expect(await shown()).toContain('当前模型用不了');
      await ctx.agent.models.set(ctx.scope, 'deepseek/deepseek-v4-pro');
      expect(await shown()).not.toContain('⚠️');
      opencode.store('openai', { type: 'key', key: 'k' });
      await ctx.agent.models.clear(ctx.scope);
      expect(await shown()).not.toContain('⚠️');
    });
  });

  it('finds a provider by name where there are more than a card can hold, the best known first', async () => {
    const catalog = Object.fromEntries(Array.from({ length: 340 }, (_, index) => [`vendor-${String(index)}`, { name: `Vendor ${String(index)}`, models: ['m'] }]));
    await withContext(async (ctx, _root, channel) => {
      ctx.requestSecret = vi.fn(async () => ({ saved: Promise.resolve(false) }));
      await beginWizard(ctx, 'provider-add');
      const card = text(lastCard(channel));
      expect(card).toContain('"select_static"');
      expect(card.length).toBeLessThan(28_000);
      expect(card.indexOf('OpenAI')).toBeGreaterThan(0);
      expect(card.indexOf('OpenAI')).toBeLessThan(card.indexOf('Vendor 0'));
      expect(card).not.toContain('Vendor 339');
      await handleWizardCardAction(pick(lastCard(channel), 'search'), undefined, ctx);
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'nobody' }, ctx);
      expect(text(lastCard(channel))).toContain('没有匹配的服务商');
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'VENDOR 339' }, ctx);
      await handleWizardCardAction(pick(lastCard(channel), 'vendor-339'), undefined, ctx);
      expect(ctx.requestSecret).toHaveBeenCalledWith('vendor-339');
    }, { catalog: { ...catalog, openai: CATALOG.openai! }, keys: [] });
  });

  it('asks for what a provider needs besides its key', async () => {
    await withContext(async (ctx, opencode, channel) => {
      ctx.requestSecret = vi.fn(async (ref: string) => {
        await ctx.agent.providers.setCredential(ref, 'k');
        return { saved: Promise.resolve(true) };
      });
      await beginWizard(ctx, 'provider-add');
      await handleWizardCardAction(pick(lastCard(channel), 'azure'), undefined, ctx);
      expect(text(lastCard(channel))).toContain('Resource name');
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'my-resource' }, ctx);
      await vi.waitFor(() => expect(channel.markdowns.at(-1)).toContain('已添加 Azure'));
      expect(opencode.credentials.map(({ value }) => value)).toEqual([{ type: 'key', key: 'k', metadata: { resourceName: 'my-resource' } }]);
    }, { catalog: { azure: { name: 'Azure', models: ['gpt'], form: [{ key: 'resourceName', title: 'Resource name', placeholder: 'my-models' }] } }, keys: [] });
  });

  it('stays within what Feishu accepts for a gateway with hundreds of models, all of which can be found', async () => {
    const models = Array.from({ length: 400 }, (_, index) => `some-vendor/a-rather-long-model-name-${String(index)}`);
    await withContext(async (ctx, _root, channel) => {
      await handleConfigHubAction('refresh', ctx);
      expect(text(lastCard(channel)).length).toBeLessThan(28_000);
      expect(text(lastCard(channel))).toContain('查找模型（共 400 个）');
      await handleConfigHubAction('model-find', ctx);
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'nothing-like-it' }, ctx);
      expect(text(lastCard(channel))).toContain('没有匹配的模型');
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'NAME' }, ctx);
      expect(text(lastCard(channel)).length).toBeLessThan(28_000);
      await handleConfigHubAction('model-find', ctx);
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'NAME-399' }, ctx);
      await handleWizardCardAction(choose(lastCard(channel), 0), undefined, ctx);
      expect(ctx.agent.models.get(ctx.scope)).toBe('openrouter/some-vendor/a-rather-long-model-name-399');
    }, { catalog: { openrouter: { name: 'OpenRouter', models } }, keys: ['openrouter'] });
  });

  it('applies and resets a model directly from the hub card', async () => {
    await withContext(async (ctx, _root, channel) => {
      await handleConfigHubAction(
        'model-use-direct',
        ctx,
        { option: 'deepseek/deepseek-v4-pro' },
      );
      expect(ctx.agent.models.get('chat-a')).toBe('deepseek/deepseek-v4-pro');
      expect(channel.markdowns.join('\n')).toContain('下一条消息生效');

      await handleConfigHubAction('model-reset', ctx);
      expect(ctx.agent.models.get('chat-a')).toBeUndefined();
      expect(channel.markdowns.join('\n')).toContain('已恢复默认模型');
    });
  });

  it('uses the effective role/default precedence when marking and resetting models', async () => {
    await withContext(async (ctx, _root, channel) => {
      ctx.resolveDefaultModel = async () => 'deepseek/deepseek-v4-pro';
      await handleConfigHubAction('refresh', ctx);
      expect(JSON.stringify(lastCard(channel))).toContain('initial_option":"deepseek/deepseek-v4-pro"');

      await ctx.agent.models.set(ctx.scope, 'deepseek/deepseek-v4-flash');
      await handleConfigHubAction('model-reset', ctx);
      expect(channel.markdowns.join('\n')).toContain('`deepseek/deepseek-v4-pro`');
    });
  });

  it('tells apart models of the same name and keeps the provider of the default', async () => {
    await withContext(async (ctx, _root, channel) => {
      await ctx.agent.providers.setDefaultModel('gateway-b/shared');
      ctx.resolveDefaultModel = async () => 'gateway-b/shared';
      await handleConfigHubAction('refresh', ctx);
      const card = text(lastCard(channel));
      expect(card).toContain('shared · gateway-a');
      expect(card).toContain('shared · gateway-b · 默认');
      expect(card).toContain('"initial_option":"gateway-b/shared"');
      expect(card).toContain('model-reset');
    }, { catalog: Object.fromEntries(['gateway-a', 'gateway-b'].map((id) => [id, { name: id, models: ['shared'] }])), keys: ['gateway-a', 'gateway-b'] });
  });

  it('changes the address of a provider the agent ships, but not its protocol', async () => {
    await withContext(async (ctx, opencode, channel) => {
      await beginWizard(ctx, 'provider-update');
      await handleWizardCardAction(pick(lastCard(channel), 'deepseek'), undefined, ctx);
      expect(text(lastCard(channel))).not.toContain('接口协议');
      await handleWizardCardAction(pick(lastCard(channel), 'base-url'), undefined, ctx);
      await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'https://proxy.example/v1/chat/completions' }, ctx);
      await handleWizardCardAction(confirmValue(lastCard(channel)), undefined, ctx);
      expect(opencode.config.providers().get('deepseek')).toEqual({ baseURL: 'https://proxy.example/v1', models: {} });
    });
  });

  it('falls back to markdown when the hub card send fails', async () => {
    await withContext(async (ctx, _root, channel) => {
      channel.sendCard = vi.fn(async () => {
        throw new Error('card api unavailable');
      }) as unknown as CommandChannel['sendCard'];
      await handleConfigHubAction('refresh', ctx);
      expect(channel.markdowns.join('\n')).toContain('Provider / 模型 / 凭据管理');
      expect(channel.markdowns.join('\n')).toContain('deepseek');
    });
  });
});
