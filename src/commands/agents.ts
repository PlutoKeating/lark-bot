import { bilingualMarkdown } from '../card/i18n.js';
import type { LocalizedText } from '../card/settled-card.js';
import { handleMenu } from './console.js';
import type { CommandContext } from './index.js';

/** Without arguments the card with every agent; the rest does the same in text. */
export async function handleAgent(args: string, ctx: CommandContext): Promise<void> {
  const [action = '', wanted, ...rest] = args.trim().split(/\s+/);
  const reply = ({ zh, en }: LocalizedText) => ctx.channel.sendMarkdown(
    ctx.chatId,
    bilingualMarkdown(zh, en, ctx.languagePolicies?.get().plain),
    { replyTo: ctx.messageId },
  );
  const found = await ctx.agents.check();
  if (action === '') return handleMenu('agent', ctx);
  if (action === 'reset' && wanted === undefined) {
    await ctx.agents.choices.clearAgent(ctx.scope);
    const { name } = ctx.agents.forScope(ctx.scope);
    return reply({ zh: `已跟随默认，下一条消息由 ${name} 来做。`, en: `Following the default: ${name} takes over from the next message.` });
  }
  if ((action !== 'use' && action !== 'default') || wanted === undefined || rest.length > 0) {
    return reply({
      zh: '用法：`/agent`、`/agent use <agent>`、`/agent reset`、`/agent default <agent>`（管理员）',
      en: 'Usage: `/agent`, `/agent use <agent>`, `/agent reset`, or `/agent default <agent>` (admin)',
    });
  }
  const status = found.find(({ agent }) => agent.id === wanted.toLowerCase());
  if (!status) {
    const known = found.map(({ agent }) => `\`${agent.id}\``);
    return reply({ zh: `⚠️ 没有叫 \`${wanted}\` 的 agent，可选：${known.join('、')}。`, en: `⚠️ There is no agent \`${wanted}\`; choose from ${known.join(', ')}.` });
  }
  const { agent } = status;
  if (!status.ok) {
    return reply({
      zh: `⚠️ 这台电脑上没有可用的 ${agent.name}，先按 ${agent.homepage} 装好。`,
      en: `⚠️ ${agent.name} is not available on this computer; install it from ${agent.homepage} first.`,
    });
  }
  if (action === 'use') {
    await ctx.agents.choices.setAgent(ctx.scope, agent.id);
    return reply({
      zh: `下一条消息起由 ${agent.name} 来做，聊天记录会带过去。`,
      en: `${agent.name} takes over from the next message, with the chat history.`,
    });
  }
  if (!ctx.accessManager.isAdmin(ctx.senderId)) return reply({ zh: '仅管理员可执行该操作。', en: 'Only admins can perform this operation.' });
  await ctx.agents.choices.setDefaultAgent(agent.id);
  return reply({ zh: `✅ 默认由 ${agent.name} 来做`, en: `✅ ${agent.name} is now the default` });
}
