import type { AgentModelRoute, ModelListing } from '../adapters/types.js';
import { errorMessage } from '../adapters/kit/errors.js';
import { routeText } from '../agents/models.js';
import { bilingualMarkdown } from '../card/i18n.js';
import { modelChoices, renderModelCard, renderModelPicker, type ModelPurpose } from '../card/model-card.js';
import type { LocalizedText } from '../card/settled-card.js';
import { log } from '../core/logger.js';
import type { CommandContext } from './index.js';

const NOT_ADMIN: LocalizedText = { zh: '仅管理员可执行该操作。', en: 'Only admins can perform this operation.' };

async function reply(ctx: CommandContext, { zh, en }: LocalizedText): Promise<void> {
  await ctx.channel.sendMarkdown(ctx.chatId, bilingualMarkdown(zh, en), { replyTo: ctx.messageId });
}

function notFound(id: string): LocalizedText {
  return { zh: `未找到模型 \`${id}\`，可用 /model 查看列表。`, en: `Model \`${id}\` was not found. Use /model to list models.` };
}

async function choose(ctx: CommandContext, purpose: ModelPurpose, id: string): Promise<LocalizedText> {
  if (purpose === 'default' && !ctx.accessManager.isAdmin(ctx.senderId)) return NOT_ADMIN;
  const route = await ctx.agent.catalog.find(id);
  if (route === undefined) return notFound(id);
  const selection = routeText(route);
  if (purpose === 'default') {
    await ctx.agent.models.setDefault(selection);
    return { zh: `✅ 默认模型已设为 \`${selection}\`，下一条消息生效`, en: `✅ The default model is now \`${selection}\`, from the next message` };
  }
  await ctx.agent.models.set(ctx.scope, selection);
  return { zh: `已切换到 \`${selection}\`，下一条消息生效，上下文保留。`, en: `Switched to \`${selection}\` from the next message; context is kept.` };
}

async function useDefault(ctx: CommandContext): Promise<LocalizedText> {
  await ctx.agent.models.clear(ctx.scope);
  const model = await ctx.resolveDefaultModel();
  const name = model === undefined ? '' : ` \`${model}\``;
  return { zh: `已恢复默认模型${name}，下一条消息生效。`, en: `Back to the default model${name} from the next message.` };
}

async function modelCard(ctx: CommandContext, listing: ModelListing): Promise<object> {
  const routeOf = async (selection: string | undefined): Promise<AgentModelRoute | undefined> =>
    selection === undefined ? undefined : ctx.agent.catalog.route(selection);
  const standard = await ctx.resolveDefaultModel();
  return renderModelCard({
    agent: ctx.agent,
    listing,
    current: await routeOf(ctx.agent.models.get(ctx.scope) ?? standard),
    standard: await routeOf(standard),
  });
}

/** Bare `/model` shows the card; the subcommands do the same without one. */
export async function handleModel(args: string, ctx: CommandContext): Promise<void> {
  const [sub, ...rest] = args.trim().split(/\s+/u);
  const id = rest.join(' ');
  if (sub === '') {
    let listing: ModelListing;
    try {
      listing = await ctx.agent.catalog.listing();
    } catch (error) {
      const reason = errorMessage(error);
      await reply(ctx, {
        zh: `⚠️ 读不到 ${ctx.agent.name} 的模型列表：${reason}\n先在电脑上确认 ${ctx.agent.name} 自己能用，再发一次 \`/model\`。`,
        en: `⚠️ Could not read the models of ${ctx.agent.name}: ${reason}\nCheck on the computer that ${ctx.agent.name} itself works, then send \`/model\` again.`,
      });
      return;
    }
    await ctx.channel.sendCard(ctx.chatId, await modelCard(ctx, listing), { replyTo: ctx.messageId });
  } else if ((sub === 'use' || sub === 'default') && id !== '') await reply(ctx, await choose(ctx, sub, id));
  else if (sub === 'reset') await reply(ctx, await useDefault(ctx));
  else {
    await reply(ctx, {
      zh: '用法：`/model`、`/model use <模型>`、`/model default <模型>`、`/model reset`',
      en: 'Usage: `/model`, `/model use <model>`, `/model default <model>`, or `/model reset`',
    });
  }
}

/** A tap on a model card, which turns into the next one. Returns what to tell the person who tapped. */
export async function handleModelAction(
  ctx: CommandContext,
  cardId: string,
  value: Record<string, unknown>,
  answer: { option?: string | undefined; letters?: unknown },
): Promise<LocalizedText | undefined> {
  const show = async (card: object): Promise<void> => {
    try {
      await ctx.channel.updateCard(cardId, card);
    } catch (error) {
      // The tapped card may have been recalled meanwhile.
      log.warn('models', 'card-update-failed', { scope: ctx.scope, error });
      await ctx.channel.sendCard(ctx.chatId, card, ctx.threadId ? { threadId: ctx.threadId, replyTo: cardId } : undefined);
    }
  };
  const purpose: ModelPurpose = value.purpose === 'default' ? 'default' : 'use';
  let result: LocalizedText | undefined;
  if (value.agent !== ctx.agent.id) {
    await show(await modelCard(ctx, await ctx.agent.catalog.listing()));
    return { zh: `现在由 ${ctx.agent.name} 来做，请重新选`, en: `${ctx.agent.name} does the work now; choose again` };
  }
  switch (value.action) {
    case 'find':
    case 'search': {
      if (purpose === 'default' && !ctx.accessManager.isAdmin(ctx.senderId)) return NOT_ADMIN;
      const all = modelChoices(await ctx.agent.catalog.listing());
      const letters = typeof answer.letters === 'string' ? answer.letters.trim().toLowerCase() : '';
      const found = all.filter(({ selection }) => selection.toLowerCase().includes(letters));
      await show(renderModelPicker(ctx.agent.id, found, purpose, letters !== ''));
      return undefined;
    }
    case 'use':
    case 'default':
      result = await choose(ctx, value.action, String(answer.option));
      break;
    case 'reset':
      result = await useDefault(ctx);
      break;
  }
  try {
    await show(await modelCard(ctx, await ctx.agent.catalog.listing()));
  } catch (error) {
    // What was chosen is saved all the same; only the next card is missing.
    if (result === undefined) throw error;
  }
  return result;
}
