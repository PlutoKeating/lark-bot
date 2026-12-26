import type { HandedTask } from '../jellit/link.js';
import { pays } from '../jellit/pays.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, header, inlineCode, link, md, note, shortPath, text } from './kit.js';
import { oneLine } from './task-context.js';
import type { LocalizedText } from './settled-card.js';

/** The button runs an ordinary command, which checks who pressed it. */
const run = (line: string, scope: string) => ({ cmd: 'console', line, quiet: true, scope });

export function renderHandedTaskCard(task: Pick<HandedTask, 'id' | 'title' | 'what'>, { scope, agent, cwd, from }: {
  scope: string; agent: string; cwd: string; from: string;
}): object {
  const variant = (locale: CardLocale) => {
    const t = (zh: string, en: string): string => locale === 'zh_cn' ? zh : en;
    const title = t('JellIt 交来一件事', 'A task from JellIt');
    return {
      summary: `${title}：${oneLine(task.title)}`,
      header: header(title, 'orange', from),
      // All of it, and as plain text: this is what the agent is going to read.
      body: body(
        md(`**${oneLine(task.title, 100)}**`),
        text(task.what),
        ...(pays(`${task.title}\n${task.what}`) ? [md(t('**这件事可能要花钱**', '**This may cost money**'))] : []),
        note(t(`在 ${inlineCode(shortPath(cwd))} 里做`, `Works in ${inlineCode(shortPath(cwd))}`)),
        button(t(`交给 ${agent}`, `Give it to ${agent}`), run(`/jellit do ${task.id}`, scope), { type: 'primary' }),
        button(t('不做', 'No'), run(`/jellit skip ${task.id}`, scope)),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

export function handedTaskText({ title, state }: Pick<HandedTask, 'title' | 'state'>): LocalizedText {
  const [zh, en] = {
    waiting: ['等你点头', 'Waiting for you'], declined: ['没有做', 'Not done'], working: ['交给 agent 了', 'The agent has it'],
    done: ['做完了', 'Done'], failed: ['没做成', 'Failed'], stopped: ['停下了', 'Stopped'],
  }[state] as [string, string];
  const name = oneLine(title, 100);
  return { zh: `**${name}**\n${zh}`, en: `**${name}**\n${en}` };
}

export function renderPairedCard({ name, host, scope }: { name: string; host: string; scope: string }): object {
  const variant = (locale: CardLocale) => {
    const t = (zh: string, en: string): string => locale === 'zh_cn' ? zh : en;
    const title = t('已经接上 JellIt', 'Connected to JellIt');
    return {
      summary: title,
      header: header(title, 'blue', oneLine(name)),
      body: body(
        md(t('你在 JellIt 里点了头的事会来到这个私聊，每件都等你再点一次才做。', 'What you approve in JellIt arrives in this chat. Nothing starts before you confirm it here.')),
        note(t(`经 ${inlineCode(host)} 转交，它只看得到密文。`, `Passed on by ${inlineCode(host)}, which sees only ciphertext.`)),
        button(t('断开', 'Disconnect'), run('/jellit off', scope), {
          confirm: { title: t('断开 JellIt？', 'Disconnect JellIt?'), text: t('之后它交不了事过来，正在做的会做完。', 'It can no longer hand over tasks. Work in progress goes on.') },
        }),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

export function renderMemoryCard({ installed, scope, homepage }: { installed: boolean; scope: string; homepage: string }): object {
  const variant = (locale: CardLocale) => {
    const t = (zh: string, en: string): string => locale === 'zh_cn' ? zh : en;
    const title = t('让 agent 记得你', 'An agent that remembers you');
    return {
      summary: title,
      header: header(title, 'blue', 'GleanIt'),
      body: body(
        md(installed
          ? t('这台电脑上有 GleanIt。接上以后，agent 在私聊里记得你说过的事。', 'GleanIt is on this computer. Once connected, the agent remembers what you told it, in private chats.')
          : t('GleanIt 把你们聊过的事记在你自己的电脑上，换 agent 也带得走。不接也照常用。', 'GleanIt keeps what you talked about on your own computer, also when you change agents. Everything works without it.')),
        note(t('群里不会自动带出你的私人记忆。', 'In groups your private memories are not brought up.')),
        installed
          ? button(t('接上这台电脑上的 agent', 'Connect the agents on this computer'), run('/memory connect', scope), { type: 'primary' })
          : link(t('看看 GleanIt', 'See GleanIt'), homepage),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
