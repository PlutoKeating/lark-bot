import type { ModelEntry } from '../adapters/types.js';
import { routeText } from '../agents/models.js';
import type { CommandContext } from './index.js';
import { bilingualMarkdown } from '../card/i18n.js';
import { configEnglish } from '../card/config-cards.js';

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | undefined>;
  repeated: Record<string, string[]>;
}

function parseArgs(input: string): ParsedArgs {
  const tokens = input.trim().split(/\s+/).filter(Boolean);
  const positionals: string[] = [];
  const flags: Record<string, string | undefined> = {};
  const repeated: Record<string, string[]> = {};
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const name = token.slice(2);
    const next = tokens[index + 1];
    let value: string | undefined;
    if (next !== undefined && !next.startsWith('--')) {
      value = next;
      index += 1;
    }
    flags[name] = value;
    if (value !== undefined) {
      const list = repeated[name] ?? [];
      list.push(value);
      repeated[name] = list;
    }
  }
  return { positionals, flags, repeated };
}

/** How the fields of a provider are written on the command line. */
const PROVIDER_FLAGS = {
  displayName: 'display-name', credentialRef: 'api-key-env', api: 'api', baseURL: 'base-url', models: 'model',
} as const;

async function reply(ctx: CommandContext, zhCn: string, enUs: string): Promise<void> {
  await ctx.channel.sendMarkdown(ctx.chatId, bilingualMarkdown(zhCn, enUs), {
    replyTo: ctx.messageId,
  });
}

async function requireAdmin(ctx: CommandContext): Promise<boolean> {
  if (!ctx.accessManager.isAdmin(ctx.senderId)) {
    await reply(ctx, '仅管理员可执行该操作。', 'Only admins can perform this operation.');
    return false;
  }
  return true;
}

function modelInput(args: {
  id: string;
  flags: Record<string, string | undefined>;
}): ModelEntry {
  const rawModalities = args.flags['input-modalities'];
  const inputModalities = rawModalities === undefined
    ? undefined
    : rawModalities.split(',').map((value) => value.trim()).filter(Boolean);
  if (inputModalities?.some((value) => value !== 'text' && value !== 'image')) {
    throw new Error('--input-modalities 仅支持逗号分隔的 text,image');
  }
  return {
    id: args.id,
    ...(args.flags.name === undefined ? {} : { name: args.flags.name }),
    ...(inputModalities === undefined ? {} : { inputModalities: inputModalities as Array<'text' | 'image'> }),
  };
}

export async function handleModel(args: string, ctx: CommandContext): Promise<void> {
  const { positionals, flags } = parseArgs(args);
  const [sub, ...rest] = positionals;

  if (!sub) {
    const override = ctx.agent.models.get(ctx.scope);
    const fallback = await ctx.resolveDefaultModel() ?? '-';
    const active = override ?? fallback;
    const agentDefault = await ctx.agent.providers.defaultModelSelection();
    const providers = await ctx.agent.providers.listProviders();
    const modelLines = providers.flatMap((provider) =>
      provider.models.map((model) => `- \`${provider.id}/${model.id}\``),
    );
    await reply(
      ctx,
      [
        `**当前会话模型**：\`${active}\`${override ? '（会话级）' : '（默认来源）'}`,
        `**${ctx.agent.name} 默认模型**：${agentDefault ? `\`${agentDefault.model}\`（provider \`${agentDefault.provider}\`）` : '(未设置)'}`,
        `**这里没有单独选择时**：\`${fallback}\``,
        '',
        '**可用模型**：',
        ...(modelLines.length > 0 ? modelLines : ['（暂无）']),
        '',
        '用法：`/model use <provider/model>`（也兼容唯一模型 ID）、`/model default <id>`、`/model reset`、`/model add|remove <provider> <modelId> [--name <name>] [--input-modalities text,image]`',
      ].join('\n'),
      [
        `**Current session model**: \`${active}\`${override ? ' (session override)' : ' (default source)'}`,
        `**Default model of ${ctx.agent.name}**: ${agentDefault ? `\`${agentDefault.model}\` (provider \`${agentDefault.provider}\`)` : '(not set)'}`,
        `**Used where nothing was chosen**: \`${fallback}\``,
        '',
        '**Available models**:',
        ...(modelLines.length > 0 ? modelLines : ['(none)']),
        '',
        'Usage: `/model use <provider/model>` (a unique bare model ID also works), `/model default <id>`, `/model reset`, or `/model add|remove <provider> <modelId> [--name <name>] [--input-modalities text,image]`',
      ].join('\n'),
    );
    return;
  }

  if (sub === 'use') {
    const id = rest.join(' ').trim();
    if (!id) {
      await reply(ctx, '用法：`/model use <provider/model>`（也兼容唯一模型 ID）', 'Usage: `/model use <provider/model>` (a unique bare model ID also works)');
      return;
    }
    let route;
    try {
      route = await ctx.agent.providers.useModel(id, ctx.accessManager.isAdmin(ctx.senderId));
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      await reply(ctx, `⚠️ ${problem}`, `⚠️ ${configEnglish(problem)}`);
      return;
    }
    if (!route) {
      await reply(ctx, `未找到模型 \`${id}\`，可用 /model 查看列表。`, `Model \`${id}\` was not found. Use /model to list models.`);
      return;
    }
    const selection = routeText(route);
    await ctx.agent.models.set(ctx.scope, selection);
    await reply(ctx, `已热切换当前会话模型：\`${selection}\`（下一轮消息生效）。要改所有会话的默认模型，请用 \`/model default\`。`, `Switched this session to \`${selection}\` from the next message. Use \`/model default\` to change the default of every conversation.`);
    return;
  }

  if (sub === 'reset') {
    const cleared = ctx.agent.models.get(ctx.scope) !== undefined;
    await ctx.agent.models.clear(ctx.scope);
    await reply(ctx, cleared ? '已清除当前会话模型覆盖，恢复 bot 默认模型。' : '当前会话没有模型覆盖。', cleared ? 'Cleared this session’s model override and restored the bot default.' : 'This session has no model override.');
    return;
  }

  if (sub === 'default') {
    const id = rest.join(' ').trim();
    if (!id) {
      await reply(ctx, '用法：`/model default <modelId>`', 'Usage: `/model default <modelId>`');
      return;
    }
    if (!(await requireAdmin(ctx))) return;
    if (!await ctx.agent.providers.resolveModelRoute(id)) {
      await reply(ctx, `未找到模型 \`${id}\`，可用 /model 查看列表。`, `Model \`${id}\` was not found. Use /model to list models.`);
      return;
    }
    const selection = routeText(await ctx.agent.providers.setDefaultModel(id));
    await ctx.agent.models.setDefault(selection);
    await reply(
      ctx,
      `已设默认模型：\`${selection}\`（${ctx.agent.name} 自己的配置也已更新），下一条消息生效。`,
      `The default model is now \`${selection}\`, also in the configuration of ${ctx.agent.name}, from the next message.`,
    );
    return;
  }

  if (sub === 'add' || sub === 'remove') {
    if (!(await requireAdmin(ctx))) return;
    const providerId = rest[0];
    const id = rest[1];
    if (!providerId || !id) {
      await reply(ctx, `用法：\`/model ${sub} <provider> <modelId> [--name <name>] [--input-modalities text,image]\``, `Usage: \`/model ${sub} <provider> <modelId> [--name <name>] [--input-modalities text,image]\``);
      return;
    }
    if (sub === 'add') {
      await ctx.agent.providers.addModel(providerId, modelInput({ id, flags }));
      await reply(ctx, `已保存模型：\`${providerId}\` → \`${id}\`（${ctx.agent.name} 的配置已更新，下一请求生效）。`, `Saved model \`${providerId}\` → \`${id}\`. The configuration of ${ctx.agent.name} was updated; the next request will use it.`);
    } else {
      const removed = await ctx.agent.providers.removeModel(providerId, id);
      await reply(ctx, removed ? `已删除模型：\`${providerId}\` → \`${id}\`。` : `未找到模型：\`${id}\`。`, removed ? `Removed model \`${providerId}\` → \`${id}\`.` : `Model not found: \`${id}\`.`);
    }
    return;
  }

  await reply(ctx, '未知 `/model` 子命令，请使用 use / default / reset / add / remove。', 'Unknown `/model` subcommand. Use use / default / reset / add / remove.');
}

export async function handleProvider(args: string, ctx: CommandContext): Promise<void> {
  const { positionals, flags, repeated } = parseArgs(args);
  const [sub, id] = positionals;

  if ((sub === 'add' || sub === 'update') && id) {
    if (!(await requireAdmin(ctx))) return;
    const provided = new Set([...Object.keys(flags), ...Object.keys(repeated)]);
    if (provided.has('api-key')) {
      await reply(ctx, '普通命令不接受密钥值。请先设置引用，再使用 `/secret set credential <引用名>`。', 'Ordinary commands do not accept secret values. Configure a reference, then use `/secret set credential <reference>`.');
      return;
    }
    const available = ctx.agent.providers.editableFields(id).map((field) => PROVIDER_FLAGS[field]);
    const unsupported = [...provided].filter((name) => !(available as string[]).includes(name));
    if (unsupported.length > 0) {
      await reply(ctx, `不支持的参数：${unsupported.map((name) => `--${name}`).join('、')}。可用：${available.map((name) => `--${name}`).join(' / ')}`, `Unsupported flags: ${unsupported.map((name) => `--${name}`).join(', ')}. Available: ${available.map((name) => `--${name}`).join(' / ')}`);
      return;
    }
    if (provided.size === 0) {
      const usage = `/provider add|update ${id} ${available.map((name) => `[--${name} <…>]`).join(' ')}`;
      await reply(ctx, `用法：\`${usage}\``, `Usage: \`${usage}\``);
      return;
    }
    const models = (repeated.model ?? []).map((modelId) => ({ id: modelId }));
    try {
      await ctx.agent.providers.upsertProvider({
        id,
        ...(flags['display-name'] ? { displayName: flags['display-name'] } : {}),
        ...(flags['api-key-env'] ? { credentialRef: flags['api-key-env'] } : {}),
        ...(flags.api ? { api: flags.api } : {}),
        ...(flags['base-url'] ? { baseURL: flags['base-url'] } : {}),
        ...(models.length > 0 ? { models } : {}),
      });
      const protocolNote = flags.api ? `协议 \`${flags.api}\`` : '协议不变';
      const modelNote = models.length > 0 ? `，models 已${sub === 'add' ? '写入' : '替换为'} ${models.length} 个` : '';
      const provider = (await ctx.agent.providers.listProviders()).find((candidate) => candidate.id === id);
      const reference = provider?.credentialRef;
      await reply(
        ctx,
        [
          `已${sub === 'add' ? '添加' : '更新'} provider：\`${id}\`（${protocolNote}${modelNote}）。`,
          '',
          reference === undefined
            ? '`/key set` 的引用名不会自动关联 provider；未设 `--api-key-env` 时密钥不会生效。'
            : `凭据引用是 \`${reference}\`，可用 \`/key set ${reference}\` 打开安全表单。`,
          '',
          '密钥不会显示在聊天中。',
          `协议可选：${ctx.agent.providers.protocols.join(' / ')}`,
        ].join('\n'),
        [
          `${sub === 'add' ? 'Added' : 'Updated'} provider \`${id}\`${models.length > 0 ? ` with ${models.length} model(s)` : ''}.`,
          '',
          reference === undefined
            ? '`/key set` references are not linked automatically. Set `--api-key-env` on the provider before storing that reference.'
            : `The credential reference is \`${reference}\`; use \`/key set ${reference}\` to open the secure form.`,
          '',
          'Secrets are never shown in chat.',
          `Protocols: ${ctx.agent.providers.protocols.join(' / ')}`,
        ].join('\n'),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await reply(ctx, `操作失败：${message}`, `Operation failed: ${message}`);
    }
    return;
  }

  if (sub === 'remove' && id) {
    if (!(await requireAdmin(ctx))) return;
    const removed = await ctx.agent.providers.removeProvider(id);
    await reply(ctx, removed ? `已删除 provider：\`${id}\`（${ctx.agent.name} 的配置已更新${ctx.agent.providers.removesKey(id) ? '，对应密钥也已删除' : ''}）。` : `未找到 provider：\`${id}\`。`, removed ? `Removed provider \`${id}\`; the configuration of ${ctx.agent.name} was updated${ctx.agent.providers.removesKey(id) ? ' and its key was deleted' : ''}.` : `Provider not found: \`${id}\`.`);
    return;
  }

  await reply(
    ctx,
    [
      '用法：',
      '- `/provider add <id> --api <protocol> --base-url <url> --model <modelId> [--model <modelId> ...] [--display-name <name>] [--api-key-env <ref>]`',
      '- `/provider update <id> [--api <protocol>] [--base-url <url>] [--model <modelId> ...] [--display-name <name>] [--api-key-env <ref>]`',
      '- `/provider remove <id>`',
      '',
      `密钥值请用 /key set 安全表单。协议：${ctx.agent.providers.protocols.join(' / ')}`,
    ].join('\n'),
    [
      'Usage:',
      '- `/provider add <id> --api <protocol> --base-url <url> --model <modelId> [--model <modelId> ...] [--display-name <name>] [--api-key-env <ref>]`',
      '- `/provider update <id> [--api <protocol>] [--base-url <url>] [--model <modelId> ...] [--display-name <name>] [--api-key-env <ref>]`',
      '- `/provider remove <id>`',
      '',
      `Use the /key set secure form for keys. Protocols: ${ctx.agent.providers.protocols.join(' / ')}`,
    ].join('\n'),
  );
}

export async function handleKey(args: string, ctx: CommandContext): Promise<void> {
  const { positionals } = parseArgs(args);
  const [sub, ...rest] = positionals;

  if (!sub || sub === 'list') {
    const refs = await ctx.agent.providers.listCredentialRefs();
    await reply(
      ctx,
      [
        `**${ctx.agent.name} 的凭据**（仅显示引用名，不显示值）：`,
        ...(refs.length > 0 ? refs.map((ref) => `- \`${ref}\``) : ['（暂无）']),
        '',
        '提示：环境变量中的凭据不会显示在这里。',
      ].join('\n'),
      [
        `**Credentials of ${ctx.agent.name}** (reference names only; values are hidden):`,
        ...(refs.length > 0 ? refs.map((ref) => `- \`${ref}\``) : ['(none)']),
        '',
        'Credentials supplied through environment variables are not listed here.',
      ].join('\n'),
    );
    return;
  }

  if (!(await requireAdmin(ctx))) return;

  if (sub === 'set') {
    const ref = rest[0];
    if (!ref) {
      await reply(ctx, '用法：`/key set <引用名>`（密钥值通过安全表单提交）', 'Usage: `/key set <reference>` (submit the value through the secure form)');
      return;
    }
    if (rest.length > 1) {
      await reply(ctx, '出于安全原因，普通消息中的密钥值不会被读取或保存。请重新发送 `/key set <引用名>` 并使用安全表单。', 'For safety, a secret value in an ordinary message is neither read nor stored. Send `/key set <reference>` again and use the secure form.');
      return;
    }
    if (!ctx.secretService || !ctx.senderId) {
      await reply(ctx, '当前渠道无法打开安全表单；请使用 `/secret set credential <引用名>`。', 'The secure form is unavailable; use `/secret set credential <reference>`.');
      return;
    }
    await ctx.secretService.request({ scope: ctx.scope, chatId: ctx.chatId, ...(ctx.threadId ? { threadId: ctx.threadId } : {}), agent: ctx.agent.id, ownerId: ctx.senderId, target: 'credential', reference: ref, purpose: '' });
    await reply(ctx, '已发送安全表单；密钥值不会进入 Agent 上下文。', 'Secure form sent; the value will not enter agent context.');
    return;
  }

  if (sub === 'remove') {
    const ref = rest[0];
    if (!ref) {
      await reply(ctx, '用法：`/key remove <引用名>`', 'Usage: `/key remove <reference>`');
      return;
    }
    const removed = await ctx.agent.providers.removeCredential(ref);
    await reply(ctx, removed ? `已删除凭据 \`${ref}\`。` : `未找到凭据 \`${ref}\`。`, removed ? `Removed credential \`${ref}\`.` : `Credential not found: \`${ref}\`.`);
    return;
  }

  await reply(ctx, '用法：`/key set <引用名>`、`/key remove <引用名>`、`/key list`', 'Usage: `/key set <reference>`, `/key remove <reference>`, or `/key list`');
}
