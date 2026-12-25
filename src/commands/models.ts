import { bilingualMarkdown } from '../card/i18n.js';
import type { LocalizedText } from '../card/settled-card.js';
import { wizardContext, type CommandContext } from './index.js';
import { resetModel, setDefaultModel, showModelCard, useModel } from './model-wizard.js';

/** Without arguments the model card; the rest does the same in text. */
export async function handleModel(args: string, ctx: CommandContext): Promise<void> {
  const [action = '', ...rest] = args.trim().split(/\s+/);
  const model = rest.join(' ');
  const reply = ({ zh, en }: LocalizedText) => ctx.channel.sendMarkdown(
    ctx.chatId,
    bilingualMarkdown(zh, en, ctx.languagePolicies?.get().plain),
    { replyTo: ctx.messageId },
  );
  if (action === '') return showModelCard(wizardContext(ctx));
  if (action === 'use' && model) return reply(await useModel(ctx, model));
  if (action === 'reset' && !model) return reply(await resetModel(ctx));
  if (action === 'default' && model) {
    return reply(ctx.accessManager.isAdmin(ctx.senderId)
      ? await setDefaultModel(ctx, model)
      : { zh: '仅管理员可执行该操作。', en: 'Only admins can perform this operation.' });
  }
  await reply({
    zh: '用法：`/model`、`/model use <模型>`、`/model reset`、`/model default <模型>`（管理员）',
    en: 'Usage: `/model`, `/model use <model>`, `/model reset`, or `/model default <model>` (admin)',
  });
}
