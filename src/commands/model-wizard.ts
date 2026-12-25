import type { AgentServices } from '../adapters/types.js';
import { routeText, type ModelDirectory } from '../agents/models.js';
import type { ModelStore } from '../bot/model-store.js';
import type { WizardState, WizardStore } from '../bot/wizard-store.js';
import {
  MAX_LISTED_MODELS,
  modelOptions,
  renderModelCard,
  renderModelChoiceCard,
  renderModelSearchCard,
  type ModelOption,
} from '../card/model-cards.js';
import { bilingualMarkdown } from '../card/i18n.js';
import { settleCard, type LocalizedText } from '../card/settled-card.js';
import type { AccessManager } from '../config/access-manager.js';
import { log } from '../core/logger.js';
import type { CommandChannel } from './index.js';

export interface ModelWizardContext {
  scope: string;
  chatId: string;
  /** The topic, and a message in it to reply to. */
  thread?: { threadId: string; replyTo: string };
  senderId: string;
  channel: CommandChannel;
  modelDirectory: ModelDirectory;
  accessManager: AccessManager;
  models: ModelStore;
  wizards: WizardStore;
  /** What applies here when nothing was chosen. */
  resolveDefaultModel: () => Promise<string | undefined>;
  setDefaultModel: (model: string) => Promise<void>;
  /** The bot's default as somebody set it; undefined while the agent decides. */
  chosenDefaultModel: () => string | undefined;
  /** Absent when the agent takes no keys from outside. */
  services?: AgentServices;
  /** The card that was tapped: it turns into the next one instead of leaving a trail of cards. */
  cardMessageId?: string;
}

export type ModelWizardFlow = 'model-find' | 'model-default';

const SEARCH_STEP = 0;
const CHOICE_STEP = 1;

export async function send(ctx: ModelWizardContext, { zh, en }: LocalizedText): Promise<void> {
  await ctx.channel.sendMarkdown(ctx.chatId, bilingualMarkdown(zh, en), ctx.thread ?? {});
}

/** Show a card in place of the tapped one, or below when there is none. False when neither worked. */
export async function presentCard(ctx: ModelWizardContext, card: object): Promise<boolean> {
  if (ctx.cardMessageId) {
    try {
      await ctx.channel.updateCard(ctx.cardMessageId, card);
      return true;
    } catch (error) {
      // The tapped card may have been recalled meanwhile.
      log.warn('wizard', 'card-update-failed', { scope: ctx.scope, error });
    }
  }
  try {
    await ctx.channel.sendCard(ctx.chatId, card, ctx.thread ?? {});
    return true;
  } catch (error) {
    log.warn('wizard', 'card-send-failed', { scope: ctx.scope, error });
    return false;
  }
}

/** End the dialog with its result on the tapped card, or in a message when there is no card to use. */
export async function conclude(ctx: ModelWizardContext, text: LocalizedText): Promise<void> {
  if (!await settleCard(ctx.channel, ctx.cardMessageId, text)) await send(ctx, text);
}

export const ADMINS_ONLY: LocalizedText = { zh: '仅管理员可执行该操作。', en: 'Only admins can perform this operation.' };

/** Use a model in this conversation from the next message on. */
export async function useModel(ctx: Pick<ModelWizardContext, 'scope' | 'modelDirectory' | 'models'>, selection: string): Promise<LocalizedText> {
  const route = await ctx.modelDirectory.resolve(selection);
  if (!route) return unknownModel(selection);
  ctx.models.set(ctx.scope, routeText(route));
  const { model } = await ctx.modelDirectory.names(route);
  return {
    zh: `已切换到 ${model}，下一条消息生效，上下文保留。`,
    en: `Switched to ${model} from the next message; context is kept.`,
  };
}

/** Use a model wherever no other was chosen. */
export async function setDefaultModel(ctx: Pick<ModelWizardContext, 'modelDirectory' | 'setDefaultModel'>, selection: string): Promise<LocalizedText> {
  const route = await ctx.modelDirectory.resolve(selection);
  if (!route) return unknownModel(selection);
  await ctx.setDefaultModel(routeText(route));
  const { model } = await ctx.modelDirectory.names(route);
  return { zh: `✅ 默认模型已设为 ${model}`, en: `✅ The default model is now ${model}` };
}

/** Go back to the default model in this conversation. */
export async function resetModel(ctx: Pick<ModelWizardContext, 'scope' | 'modelDirectory' | 'models' | 'resolveDefaultModel'>): Promise<LocalizedText> {
  ctx.models.clear(ctx.scope);
  const selection = await ctx.resolveDefaultModel();
  const route = selection === undefined ? undefined : await ctx.modelDirectory.resolve(selection);
  const name = route ? ` ${(await ctx.modelDirectory.names(route)).model}` : '';
  return { zh: `已恢复默认模型${name}，下一条消息生效。`, en: `Back to the default model${name} from the next message.` };
}

function unknownModel(selection: string): LocalizedText {
  return {
    zh: `⚠️ 没有找到模型 \`${selection}\`，发 \`/model\` 查看可用的。`,
    en: `⚠️ Model \`${selection}\` was not found; send \`/model\` to see what is available.`,
  };
}

async function matching(ctx: ModelWizardContext, letters: string): Promise<ModelOption[]> {
  const wanted = letters.toLowerCase();
  return modelOptions(await ctx.modelDirectory.providers())
    .filter(({ label, value }) => label.toLowerCase().includes(wanted) || value.toLowerCase().includes(wanted))
    .slice(0, MAX_LISTED_MODELS);
}

function lettersOf(state: WizardState): string {
  return typeof state.data.find === 'string' ? state.data.find : '';
}

async function showStep(ctx: ModelWizardContext, state: WizardState, problem?: LocalizedText): Promise<void> {
  const frame = { flow: state.flow, step: state.step, ...(problem ? { problem } : {}) };
  const card = state.step === SEARCH_STEP
    ? renderModelSearchCard(frame)
    : renderModelChoiceCard(frame, await matching(ctx, lettersOf(state)));
  if (await presentCard(ctx, card)) return;
  await send(ctx, {
    zh: '卡片没有发出来，请用 `/model use <模型>` 或 `/model default <模型>`。',
    en: 'The card could not be sent; use `/model use <model>` or `/model default <model>`.',
  });
}

/** Choose from every model; a list too long for one card is narrowed down with a few letters first. */
export async function beginModelWizard(ctx: ModelWizardContext, flow: ModelWizardFlow): Promise<void> {
  if (flow === 'model-default' && !ctx.accessManager.isAdmin(ctx.senderId)) return send(ctx, ADMINS_ONLY);
  const total = modelOptions(await ctx.modelDirectory.providers()).length;
  ctx.wizards.begin(ctx.scope, flow);
  const state = ctx.wizards.get(ctx.scope)!;
  state.step = total > MAX_LISTED_MODELS ? SEARCH_STEP : CHOICE_STEP;
  ctx.wizards.set(ctx.scope, state);
  await showStep(ctx, state);
}

/** Route a card action whose `value.cmd === 'wizard'`. */
export async function handleWizardCardAction(
  value: Record<string, unknown>,
  formValue: Record<string, unknown> | undefined,
  ctx: ModelWizardContext,
): Promise<void> {
  const state = ctx.wizards.get(ctx.scope);
  if (state?.flow !== value.flow || !state) {
    return conclude(ctx, {
      zh: '⚠️ 这张卡片已过期，请重新发 `/model`。',
      en: '⚠️ This card has expired; send `/model` again.',
    });
  }
  // A second tap that raced the card's update: show where the dialog is, never answer for it.
  if (state.step !== value.step) return showStep(ctx, state);
  if (value.cancel !== undefined) {
    ctx.wizards.clear(ctx.scope);
    return conclude(ctx, { zh: '已取消。', en: 'Cancelled.' });
  }
  if (state.step === SEARCH_STEP) {
    const letters = typeof formValue?.answer === 'string' ? formValue.answer.trim() : '';
    if ((await matching(ctx, letters)).length === 0) {
      return showStep(ctx, state, { zh: '没有匹配的模型，换几个字母试试', en: 'No model matches; try other letters' });
    }
    const next = { ...state, step: CHOICE_STEP, data: { find: letters } };
    ctx.wizards.set(ctx.scope, next);
    return showStep(ctx, next);
  }
  // A dropdown reports what was chosen as its option.
  const chosen = String(value.select === undefined ? value.choose : value.option);
  ctx.wizards.clear(ctx.scope);
  if (state.flow === 'model-find') return conclude(ctx, await useModel(ctx, chosen));
  await conclude(ctx, ctx.accessManager.isAdmin(ctx.senderId) ? await setDefaultModel(ctx, chosen) : ADMINS_ONLY);
}

export async function showModelCard(ctx: ModelWizardContext): Promise<void> {
  const [providers, defaultModel] = await Promise.all([ctx.modelDirectory.providers(), ctx.resolveDefaultModel()]);
  const selection = ctx.models.get(ctx.scope) ?? defaultModel;
  const current = selection === undefined ? undefined : await ctx.modelDirectory.resolve(selection);
  const currentName = current ? (await ctx.modelDirectory.names(current)).model : selection;
  if (await presentCard(ctx, renderModelCard({ providers, current, currentName, defaultModel, canConnect: ctx.services !== undefined }))) return;
  const list = modelOptions(providers).slice(0, MAX_LISTED_MODELS).map(({ value }) => `- \`${value}\``).join('\n');
  await send(ctx, {
    zh: `当前模型：${currentName ?? '由 agent 决定'}\n${list}\n用 \`/model use <模型>\` 切换。`,
    en: `Current model: ${currentName ?? 'chosen by the agent'}\n${list}\nSwitch with \`/model use <model>\`.`,
  });
}

/** Refresh the card after a change; the result is a toast on the tapped card, or a message without one. */
async function changed(ctx: ModelWizardContext, text: LocalizedText): Promise<LocalizedText | undefined> {
  if (ctx.cardMessageId === undefined) await send(ctx, text);
  await showModelCard(ctx);
  return ctx.cardMessageId === undefined ? undefined : text;
}

/** Route an action of the model card, whose `value.cmd === 'cfg'`. */
export async function handleModelCardAction(
  action: unknown,
  ctx: ModelWizardContext,
  option?: unknown,
): Promise<LocalizedText | undefined> {
  switch (action) {
    case 'model-use-direct':
      return changed(ctx, await useModel(ctx, String(option)));
    case 'model-reset':
      return changed(ctx, await resetModel(ctx));
    case 'model-find':
    case 'model-default':
      await beginModelWizard(ctx, action);
      return undefined;
    default:
      return undefined;
  }
}
