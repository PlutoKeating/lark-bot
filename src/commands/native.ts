import type { NativeCommandResult } from '../adapters/types.js';
import { bilingualMarkdown } from '../card/i18n.js';
import type { CommandContext } from './index.js';

type Text = readonly [zh: string, en: string];

async function say(ctx: CommandContext, [zh, en]: Text): Promise<void> {
  await ctx.channel.sendMarkdown(
    ctx.chatId,
    bilingualMarkdown(zh, en, ctx.languagePolicies?.get().plain),
    { replyTo: ctx.messageId },
  );
}

/** Summarize the older part of the conversation so that it takes less of the context window. */
export async function handleCompact(_args: string, ctx: CommandContext): Promise<void> {
  const cwd = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.defaultWorkspace;
  if (ctx.activeRuns.countWorkspace(ctx.scope, cwd) > 0) {
    return say(ctx, ['任务还在进行，结束后再发 `/compact`。', 'A task is running. Send `/compact` when it has ended.']);
  }
  if (ctx.sessions.resumeFor(ctx.scope, cwd, ctx.agent.id) === undefined) return say(ctx, NOTHING_TO_COMPACT);
  await say(ctx, ['正在压缩上下文，好了告诉你。', 'Compacting the context; you will hear back when it is done.']);
  const result = await ctx.nativeCommand?.('/compact', { create: false });
  if (result) await say(ctx, compactText(result));
}

const NOTHING_TO_COMPACT: Text = ['对话还不长，没有可以压缩的内容。', 'The conversation is still short; there is nothing to compact.'];

function compactText({ kind, text }: NativeCommandResult): Text {
  return kind === 'success'
    ? ['✅ 已压缩上下文。', '✅ Context compacted.']
    : [`⚠️ 没能压缩：${text}`, `⚠️ Could not compact: ${text}`];
}

const GOAL_USAGE: Text = [
  '用法：`/goal <目标>`，agent 会一轮接一轮做到完成；`/goal` 查看进度，`/goal pause|resume|clear` 暂停、继续、清除，`/goal edit <目标>` 修改。',
  'Usage: `/goal <objective>` makes the agent work turn after turn until it is done. `/goal` shows progress; `/goal pause|resume|clear` and `/goal edit <objective>` change it.',
];

/** The agent's own long-running goals: it goes on by itself until the objective is reached, and reports in its replies. */
export async function handleGoal(args: string, ctx: CommandContext): Promise<void> {
  const cwd = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.defaultWorkspace;
  const input = args.trim();
  const creates = input !== '' && !/^(?:(?:clear|pause|resume)$|edit(?:\s|$))/iu.test(input);
  if (!creates && ctx.sessions.resumeFor(ctx.scope, cwd, ctx.agent.id) === undefined) return say(ctx, GOAL_USAGE);
  const result = await ctx.nativeCommand?.(`/goal ${input}`.trim(), { create: creates });
  if (result?.kind === 'error') await say(ctx, [`⚠️ ${result.text}`, `⚠️ ${result.text}`]);
}
