import type { AgentService, AgentServices } from '../adapters/types.js';
import { routeText } from '../agents/models.js';
import { MAX_LISTED_SERVICES, renderProviderCard, renderProviderChoiceCard, renderProviderKeyCard } from '../card/provider-cards.js';
import type { LocalizedText } from '../card/settled-card.js';
import { redactSecrets } from '../config/security.js';
import type { CommandContext } from './index.js';
import { wizardContext } from './index.js';
import { ADMINS_ONLY, conclude, presentCard, send, type ModelWizardContext } from './model-wizard.js';

/** Connect the agent to a model service: pick one, paste a key, done. */
export async function handleProvider(_args: string, ctx: CommandContext): Promise<void> {
  await showProviders(wizardContext(ctx));
}

async function showProviders(ctx: ModelWizardContext, problem?: LocalizedText): Promise<void> {
  if (!ctx.accessManager.isAdmin(ctx.senderId)) return conclude(ctx, ADMINS_ONLY);
  if (!ctx.agent.adapter.services) {
    return conclude(ctx, {
      zh: '这个 agent 的 key 只能在它自己那里设置，请在电脑上登录。',
      en: 'This agent keeps its keys to itself; sign in to it on the computer.',
    });
  }
  const connected = (await ctx.agent.adapter.services.list()).filter((service) => service.connected);
  await present(ctx, renderProviderCard(connected, problem));
}

async function present(ctx: ModelWizardContext, card: object): Promise<void> {
  if (await presentCard(ctx, card)) return;
  await send(ctx, { zh: '⚠️ 卡片没有发出来，请再发一次 `/provider`。', en: '⚠️ The card could not be sent; send `/provider` again.' });
}

/** Names that contain what was typed; exactly that name alone when there is one. */
function matching(services: readonly AgentService[], typed: string): AgentService[] {
  const wanted = typed.trim().toLowerCase();
  const exact = services.filter(({ id, name }) => id === wanted || name.toLowerCase() === wanted);
  return exact.length === 1 ? exact : services.filter(({ id, name }) => id.includes(wanted) || name.toLowerCase().includes(wanted));
}

/** Route a card action whose `value.cmd === 'provider'`. The key is in `formValue` and goes nowhere but to the agent. */
export async function handleProviderCardAction(
  value: Record<string, unknown>,
  formValue: Record<string, unknown> | undefined,
  ctx: ModelWizardContext,
): Promise<void> {
  const { services } = ctx.agent.adapter;
  if (!services || value.action === 'open') return showProviders(ctx);
  if (!ctx.accessManager.isAdmin(ctx.senderId)) return send(ctx, ADMINS_ONLY);
  if (value.action === 'cancel') return conclude(ctx, { zh: '已取消。', en: 'Cancelled.' });
  const all = await services.list();
  if (value.action === 'find') {
    const matches = matching(all, String(formValue?.answer ?? ''));
    if (matches.length === 0) return showProviders(ctx, { zh: '没有找到这个服务商，换个名字试试', en: 'No such provider; try another name' });
    if (matches.length === 1) return present(ctx, renderProviderKeyCard(matches[0]!));
    return present(ctx, renderProviderChoiceCard(matches.slice(0, MAX_LISTED_SERVICES)));
  }
  // A dropdown reports what was chosen as its option.
  const service = all.find(({ id }) => id === (value.option ?? value.id));
  if (service === undefined) return showProviders(ctx);
  if (value.action === 'pick') return present(ctx, renderProviderKeyCard(service));
  if (value.action === 'remove') {
    await services.disconnect(service.id);
    return conclude(ctx, { zh: `已移除 ${service.name} 的 key。`, en: `The key for ${service.name} was removed.` });
  }
  if (value.action === 'save') await save(ctx, services, service, formValue ?? {});
}

async function save(
  ctx: ModelWizardContext,
  services: AgentServices,
  service: AgentService,
  formValue: Record<string, unknown>,
): Promise<void> {
  const text = (name: string): string => String(formValue[name] ?? '').trim();
  const key = text('key');
  if (key === '') return present(ctx, renderProviderKeyCard(service, { zh: '还没有填 key', en: 'The key is missing' }));
  await conclude(ctx, { zh: `⏳ 正在连接 ${service.name}`, en: `⏳ Connecting to ${service.name}` });
  let connection: Awaited<ReturnType<AgentServices['connect']>>;
  try {
    connection = await services.connect(service.id, key, Object.fromEntries(service.fields.map((field) => [field.key, text(`field_${field.key}`)])));
  } catch (error) {
    const reason = withoutKey(error instanceof Error ? error.message : String(error), key);
    return present(ctx, renderProviderKeyCard(service, { zh: `没有保存成功：${reason}`, en: `It could not be saved: ${reason}` }));
  }
  if (!connection.ok) {
    return present(ctx, renderProviderKeyCard(service, {
      zh: `${service.name} 不认这个 key，请检查后重新填写`, en: `${service.name} did not accept this key; check it and try again`,
    }));
  }
  const [zh, en] = await modelNews(ctx, service);
  const problem = connection.problem && withoutKey(connection.problem, key);
  await conclude(ctx, {
    zh: [`✅ ${service.name} 已连接。${zh}`, ...(problem ? [`⚠️ 试用时它回答：${problem}`] : [])].join('\n'),
    en: [`✅ ${service.name} is connected. ${en}`, ...(problem ? [`⚠️ It answered a trial request with: ${problem}`] : [])].join('\n'),
  });
}

/** Whoever connects a first service wants to use it; a default that works stays. */
async function modelNews(ctx: ModelWizardContext, service: AgentService): Promise<[zh: string, en: string]> {
  const newest = await ctx.agent.directory.newestOf(service.id);
  if (newest === undefined) return ['发 `/model` 选择模型。', 'Send `/model` to choose a model.'];
  const chosen = ctx.agent.models.default();
  if (chosen !== undefined && await ctx.agent.directory.resolve(chosen) !== undefined) {
    return ['发 `/model` 换用它的模型。', 'Send `/model` to switch to one of its models.'];
  }
  await ctx.agent.models.setDefault(routeText(newest));
  const { model } = await ctx.agent.directory.names(newest);
  return [`默认用 ${model}，现在就可以开始了；换模型发 \`/model\`。`, `The default model is ${model}, so you can start now; send \`/model\` to change it.`];
}

function withoutKey(text: string, key: string): string {
  return redactSecrets(text.replaceAll(key, '***'));
}
