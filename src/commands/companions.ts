import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { bilingualMarkdown } from '../card/i18n.js';
import { handedTaskText, renderMemoryCard, renderPairedCard } from '../card/jellit-card.js';
import { settleCard } from '../card/settled-card.js';
import { RelayError } from '../jellit/relay.js';
import { INVITATION, readInvitation } from '../jellit/seal.js';
import { captureOutput } from '../platform/capture-output.js';
import type { CommandContext } from './index.js';

export const GLEANIT_HOMEPAGE = 'https://gleanit.plutokeating.beer';
const CONNECT_TIMEOUT_MS = 60_000;

/** The program of GleanIt, also where a service does not have it on its PATH. */
async function gleanit(): Promise<string | undefined> {
  const own = join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'glit.exe' : 'glit');
  for (const command of ['glit', ...(existsSync(own) ? [own] : [])]) {
    if ((await captureOutput(command, ['--version'], 5_000)).code === 0) return command;
  }
  return undefined;
}

const say = (ctx: CommandContext, zh: string, en: string): Promise<void> =>
  ctx.channel.sendMarkdown(ctx.chatId, bilingualMarkdown(zh, en, ctx.languagePolicies?.get().plain), { replyTo: ctx.messageId });

/** `/memory`: the way to GleanIt, for people who want an agent that remembers. */
export async function handleMemory(args: string, ctx: CommandContext, find: () => Promise<string | undefined> = gleanit): Promise<void> {
  const command = await find();
  if (args.trim() !== 'connect' || command === undefined) {
    await ctx.channel.sendCard(ctx.chatId, renderMemoryCard({ installed: command !== undefined, scope: ctx.scope, homepage: GLEANIT_HOMEPAGE }), { replyTo: ctx.messageId });
    return;
  }
  if (!ctx.accessManager.isAdmin(ctx.senderId)) return say(ctx, '仅管理员可执行该操作。', 'Only admins can perform this operation.');
  const { code, stdout, stderr } = await captureOutput(command, ['connect'], CONNECT_TIMEOUT_MS);
  if (code !== 0) {
    const reason = (stderr || stdout).trim().slice(-300);
    return say(ctx, `没有接上：${reason}`, `Could not connect: ${reason}`);
  }
  await say(ctx, '接上了，从下一个新会话起，agent 就记得你。', 'Connected. From your next session on, the agent remembers you.');
}

/** What JellIt shows for pairing works when it is simply sent to the bot. */
export function isJellitInvitation(text: string): boolean {
  return INVITATION.test(text.trim());
}

/** `/jellit`: takes over what the person approved in JellIt. */
export async function handleJellit(args: string, ctx: CommandContext): Promise<void> {
  const { jellit, senderId } = ctx;
  if (!jellit || !senderId) return say(ctx, '这里用不了。', 'Not available here.');
  if (ctx.chatMode !== 'p2p') return say(ctx, '请在和机器人的私聊里做这件事。', 'Please do this in a private chat with the bot.');
  if (!ctx.accessManager.isAdmin(senderId)) return say(ctx, '仅管理员可执行该操作。', 'Only admins can perform this operation.');
  const [action = '', id = ''] = args.trim().split(/\s+/u);
  const { paired } = jellit;
  if (isJellitInvitation(action)) {
    const invitation = readInvitation(action);
    if (!invitation) return say(ctx, '这串内容不完整，请在 JellIt 里重新复制。', 'This text is incomplete. Copy it from JellIt again.');
    try {
      await jellit.pair(invitation, { person: senderId, chatId: ctx.chatId, scope: ctx.scope }, ctx.agent.name);
    } catch (error) {
      if (error instanceof RelayError && error.over) return say(ctx, '这串内容已经用过或过期了，请在 JellIt 里重新生成。', 'This text was used or has expired. Make a new one in JellIt.');
      return say(ctx, '现在连不上 JellIt，请过会儿再发一次。', 'JellIt cannot be reached right now. Send it again in a while.');
    }
    await ctx.channel.sendCard(ctx.chatId, renderPairedCard({ ...jellit.paired!, scope: ctx.scope }), { replyTo: ctx.messageId });
    return;
  }
  if (action === 'off') {
    await jellit.unpair();
    return say(ctx, '已断开 JellIt。', 'Disconnected from JellIt.');
  }
  if (action === 'do' || action === 'skip') {
    const task = await jellit.decide(id, action === 'do', senderId);
    if (!task) return say(ctx, '这件事已经处理过了。', 'This has already been settled.');
    await settleCard(ctx.channel, ctx.messageId, handedTaskText(task));
    return;
  }
  if (paired) {
    await ctx.channel.sendCard(ctx.chatId, renderPairedCard({ ...paired, scope: ctx.scope }), { replyTo: ctx.messageId });
    return;
  }
  await say(
    ctx,
    '在 JellIt 的设置里点「接上 HailIt」，把它给的那串内容发到这里。',
    'In the settings of JellIt choose “Connect HailIt” and send the text it shows here.',
  );
}
