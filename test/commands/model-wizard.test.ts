import { describe, expect, it, vi } from 'vitest';
import type { AgentProvider } from '../../src/adapters/types.js';
import { ModelStore } from '../../src/bot/model-store.js';
import { WizardStore } from '../../src/bot/wizard-store.js';
import type { AccessManager } from '../../src/config/access-manager.js';
import type { CommandChannel } from '../../src/commands/index.js';
import {
  beginModelWizard,
  handleModelCardAction,
  handleWizardCardAction,
  showModelCard,
  type ModelWizardContext,
} from '../../src/commands/model-wizard.js';
import { modelsOf } from '../fixtures/agent.js';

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

type Channel = CardCapture & CommandChannel;

function setup(providers?: AgentProvider[]): { ctx: ModelWizardContext; channel: Channel } {
  const channel = fakeChannel();
  const ctx: ModelWizardContext = {
    scope: 'chat-a',
    chatId: 'chat-a',
    senderId: 'ou_admin',
    channel,
    modelDirectory: modelsOf(providers),
    accessManager: adminAccess(),
    models: new ModelStore(),
    wizards: new WizardStore(),
    resolveDefaultModel: async () => 'alpha/fast',
    setDefaultModel: vi.fn(async () => {}), chosenDefaultModel: () => undefined,
  };
  return { ctx, channel };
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

function cancelValue(card: Record<string, unknown>): Record<string, unknown> {
  return buttonsOf(card).find((button) => button.value?.cancel !== undefined)?.value ?? {};
}

const text = (card: unknown) => JSON.stringify(card);

const manyModels = (count: number): AgentProvider[] => [{
  id: 'openrouter', name: 'OpenRouter',
  models: Array.from({ length: count }, (_, index) => {
    const id = `some-vendor/a-rather-long-model-name-${String(index)}`;
    return { id, name: id };
  }),
}];

describe('model cards', () => {
  it('lets only administrators set the default, also when they lose that right halfway', async () => {
    const { ctx, channel } = setup();
    await beginModelWizard({ ...ctx, senderId: 'ou_bystander' }, 'model-default');
    expect(channel.markdowns.join('\n')).toContain('仅管理员可执行');
    expect(ctx.wizards.get('chat-a')).toBeUndefined();

    await beginModelWizard(ctx, 'model-default');
    await handleWizardCardAction(choose(lastCard(channel), 1), undefined, { ...ctx, senderId: 'ou_bystander' });
    expect(ctx.setDefaultModel).not.toHaveBeenCalled();
  });

  it('stays in the topic it was started in', async () => {
    const { ctx, channel } = setup();
    ctx.thread = { threadId: 'omt_1', replyTo: 'om_1' };
    await showModelCard(ctx);
    expect(channel.sendCard).toHaveBeenLastCalledWith('chat-a', expect.anything(), { threadId: 'omt_1', replyTo: 'om_1' });
  });

  it('cancel clears the dialog', async () => {
    const { ctx, channel } = setup();
    await beginModelWizard(ctx, 'model-find');
    await handleWizardCardAction(cancelValue(lastCard(channel)), undefined, ctx);
    expect(ctx.wizards.get('chat-a')).toBeUndefined();
    expect(channel.markdowns.join('\n')).toContain('已取消');
  });

  it('turns the tapped card into the next step, and reports a refused answer on it', async () => {
    const { ctx, channel } = setup(manyModels(100));
    const updateCard = vi.fn().mockResolvedValue(undefined);
    ctx.channel = { ...ctx.channel, updateCard };
    ctx.cardMessageId = 'hub';
    const shown = () => updateCard.mock.calls.at(-1)![1] as Record<string, unknown>;
    await handleModelCardAction('model-find', ctx);
    await handleWizardCardAction(wizardValue(shown()), { answer: 'nothing-like-it' }, ctx);
    expect(wizardValue(shown()).step).toBe(0);
    expect(text(shown())).toContain('⚠️ 没有匹配的模型');
    await handleWizardCardAction(cancelValue(shown()), undefined, ctx);
    expect(text(shown())).toContain('已取消');
    expect(updateCard.mock.calls.every(([id]) => id === 'hub')).toBe(true);
    expect(channel.markdowns).toEqual([]);
    expect(channel.sendCard).not.toHaveBeenCalled();
  });

  it('renders schema-2.0 cards without the deprecated action container', async () => {
    const { ctx, channel } = setup(manyModels(100));
    await showModelCard(ctx);
    await beginModelWizard(ctx, 'model-find');
    const search = text(lastCard(channel));
    expect(search).toContain('"tag":"form"');
    expect(search).toContain('"form_action_type":"submit"');
    await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'name' }, ctx);
    expect(channel.cards).toHaveLength(3);
    for (const card of channel.cards) expect(text(card)).not.toContain('"tag":"action"');
  });

  it('switches this conversation without admin rights', async () => {
    const { ctx, channel } = setup();
    ctx.senderId = 'ou_bystander';
    await beginModelWizard(ctx, 'model-find');
    await handleWizardCardAction(choose(lastCard(channel), 1), undefined, ctx);
    expect(ctx.models.get('chat-a')).toBe('alpha/strong');
    expect(channel.markdowns.join('\n')).toContain('已切换到 Strong');
  });

  it('keeps the current step when a second tap arrives for the previous one', async () => {
    const { ctx, channel } = setup(manyModels(100));
    await beginModelWizard(ctx, 'model-find');
    const search = wizardValue(lastCard(channel));
    await handleWizardCardAction(search, { answer: 'name-7' }, ctx);
    await handleWizardCardAction(search, { answer: 'name-8' }, ctx);
    expect(wizardValue(lastCard(channel)).step).toBe(1);
    expect(text(lastCard(channel))).toContain('name-7');
    expect(text(lastCard(channel))).not.toContain('name-8');
    expect(ctx.wizards.get('chat-a')).toBeDefined();
  });

  it('says so when the card is older than the dialog', async () => {
    const { ctx, channel } = setup();
    await handleWizardCardAction({ flow: 'model-find', step: 1, choose: 'alpha/strong' }, undefined, ctx);
    expect(channel.markdowns.join('\n')).toContain('已过期');
    expect(ctx.models.get('chat-a')).toBeUndefined();
  });

  it('sends the result as a message when the tapped card cannot be updated', async () => {
    const { ctx, channel } = setup();
    await beginModelWizard(ctx, 'model-find');
    const card = lastCard(channel);
    ctx.channel = { ...ctx.channel, updateCard: vi.fn().mockRejectedValue(new Error('recalled')) };
    ctx.cardMessageId = 'hub';
    await handleWizardCardAction(choose(card, 0), undefined, ctx);
    expect(channel.markdowns.join('\n')).toContain('已切换到');
  });

  it('sets the default model', async () => {
    const { ctx, channel } = setup();
    await handleModelCardAction('model-default', ctx);
    await handleWizardCardAction(choose(lastCard(channel), 1), undefined, ctx);
    expect(ctx.setDefaultModel).toHaveBeenCalledWith('alpha/strong');
    expect(ctx.models.get('chat-a')).toBeUndefined();
    expect(channel.markdowns.join('\n')).toContain('默认模型已设为');
  });

  it('offers every model at once, marks the one in use, and offers the default', async () => {
    const { ctx, channel } = setup();
    await showModelCard(ctx);
    const card = text(lastCard(channel));
    expect(card).toContain('initial_option":"alpha/fast"');
    expect(card).toContain('model-use-direct');
    expect(card).toContain('model-reset');
    expect(card).toContain('model-default');
    expect(card).not.toContain('model-find');
  });

  it('warns only when the model in use cannot be used', async () => {
    const { ctx, channel } = setup();
    ctx.models.set(ctx.scope, 'gone/model');
    await showModelCard(ctx);
    expect(text(lastCard(channel))).toContain('当前模型用不了');
    ctx.models.set(ctx.scope, 'gateway/model-a');
    await showModelCard(ctx);
    expect(text(lastCard(channel))).not.toContain('⚠️');
    ctx.models.clear(ctx.scope);
    ctx.resolveDefaultModel = async () => undefined;
    await showModelCard(ctx);
    expect(text(lastCard(channel))).not.toContain('⚠️');
  });

  it('says where to sign in when the agent has no model', async () => {
    const { ctx, channel } = setup([]);
    await showModelCard(ctx);
    expect(text(lastCard(channel))).toContain('请先在电脑上登录 agent');
  });

  it('stays within what Feishu accepts for a gateway with hundreds of models, all of which can be found', async () => {
    const { ctx, channel } = setup(manyModels(400));
    await showModelCard(ctx);
    expect(text(lastCard(channel)).length).toBeLessThan(28_000);
    expect(text(lastCard(channel))).toContain('查找模型（共 400 个）');
    await handleModelCardAction('model-find', ctx);
    await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'NAME' }, ctx);
    expect(text(lastCard(channel)).length).toBeLessThan(28_000);
    await handleModelCardAction('model-find', ctx);
    await handleWizardCardAction(wizardValue(lastCard(channel)), { answer: 'NAME-399' }, ctx);
    await handleWizardCardAction(choose(lastCard(channel), 0), undefined, ctx);
    expect(ctx.models.get(ctx.scope)).toBe('openrouter/some-vendor/a-rather-long-model-name-399');
  });

  it('applies and resets a model directly from the card', async () => {
    const { ctx, channel } = setup();
    await handleModelCardAction('model-use-direct', ctx, 'alpha/strong');
    expect(ctx.models.get('chat-a')).toBe('alpha/strong');
    expect(channel.markdowns.join('\n')).toContain('下一条消息生效');

    ctx.resolveDefaultModel = async () => 'gateway/model-a';
    await handleModelCardAction('model-reset', ctx);
    expect(ctx.models.get('chat-a')).toBeUndefined();
    expect(channel.markdowns.join('\n')).toContain('已恢复默认模型 Model A');
  });

  it('reports a change on the tapped card instead of in a message', async () => {
    const { ctx, channel } = setup();
    ctx.channel = { ...ctx.channel, updateCard: vi.fn().mockResolvedValue(undefined) };
    ctx.cardMessageId = 'hub';
    await expect(handleModelCardAction('model-use-direct', ctx, 'alpha/strong')).resolves.toMatchObject({ zh: expect.stringContaining('Strong') });
    expect(ctx.channel.updateCard).toHaveBeenCalledOnce();
    expect(channel.markdowns).toEqual([]);
  });

  it('tells apart models of the same name', async () => {
    const { ctx, channel } = setup(['a', 'b'].map((id) => ({ id: `gateway-${id}`, name: `Gateway ${id}`, models: [{ id: 'shared', name: 'shared' }] })));
    ctx.resolveDefaultModel = async () => 'gateway-b/shared';
    await showModelCard(ctx);
    const card = text(lastCard(channel));
    expect(card).toContain('shared · Gateway a');
    expect(card).toContain('shared · Gateway b · 默认');
    expect(card).toContain('"initial_option":"gateway-b/shared"');
  });

  it('lists the models in a message when the card cannot be sent', async () => {
    const { ctx, channel } = setup();
    channel.sendCard = vi.fn(async () => { throw new Error('card api unavailable'); }) as unknown as CommandChannel['sendCard'];
    await showModelCard(ctx);
    expect(channel.markdowns.join('\n')).toContain('当前模型：Fast');
    expect(channel.markdowns.join('\n')).toContain('`gateway/model-a`');
  });
});
