import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, header, inlineCode, md, note } from './kit.js';
import { oneLine } from './task-context.js';
import type { LocalizedText } from './settled-card.js';
import type { GroupChoice, HeldMessage } from '../bot/group-consent.js';

export interface AskedGroup {
  chatId: string;
  name?: string | undefined;
  members?: number | undefined;
  held?: readonly HeldMessage[];
}

/** The latest lines are enough to see what the group is after. */
const SHOWN = 3;

export function renderGroupConsentCard({ chatId, name, members, held = [] }: AskedGroup): object {
  const variant = (locale: CardLocale) => {
    const t = (zh: string, en: string): string => locale === 'zh_cn' ? zh : en;
    const title = t('让这个群指挥你的电脑？', 'Let this group direct your computer?');
    const choose = (choice: GroupChoice) => ({ cmd: 'group-consent', group: chatId, choice });
    return {
      summary: title,
      header: header(title, 'orange', oneLine(name ?? chatId, 60)),
      body: body(
        md(members === undefined
          ? t('放行后，**群里每个人**都能让 agent 在你的电脑上读写文件、执行命令。', 'Once allowed, **everybody in the group** can have the agent read and write files and run commands on your computer.')
          : t(`放行后，**群里 ${members} 个人**都能让 agent 在你的电脑上读写文件、执行命令。`, `Once allowed, **all ${members} people in the group** can have the agent read and write files and run commands on your computer.`)),
        ...(held.length === 0 ? [] : [md([
          held.length > SHOWN
            ? t(`**${held.length} 条在等**，最近 ${SHOWN} 条：`, `**${held.length} waiting**, the last ${SHOWN}:`)
            : t(`**${held.length} 条在等**`, `**${held.length} waiting**`),
          ...held.slice(-SHOWN).map(({ senderName, content }) =>
            `- ${senderName ? `${oneLine(senderName, 20)}${t('：', ': ')}` : ''}${inlineCode(oneLine(content, 80))}`),
        ].join('\n'))]),
        note(t('agent 做事前问不问，看它自己的权限设置。', 'Whether the agent asks first is up to its own permission settings.')),
        button(t('放行这个群', 'Allow this group'), choose('this'), { type: 'primary' }),
        button(t('所有群都放行', 'Allow all groups'), choose('all')),
        button(t('不放行', 'No'), choose('no')),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

export function groupConsentText({ chatId, name }: AskedGroup, choice: GroupChoice): LocalizedText {
  const group = `**${oneLine(name ?? chatId, 60)}**`;
  if (choice === 'no') return { zh: `没有放行 ${group}。改主意时发 \`/invite remove group ${chatId}\`，下次再问你。`, en: `${group} may not direct this computer. To be asked again, send \`/invite remove group ${chatId}\`.` };
  return choice === 'all'
    ? { zh: '✅ 所有群都放行了。收回：`/invite remove group all`', en: '✅ All groups are allowed. To take it back: `/invite remove group all`' }
    : { zh: `✅ 已放行 ${group}。收回：\`/invite remove group ${chatId}\``, en: `✅ ${group} is allowed. To take it back: \`/invite remove group ${chatId}\`` };
}
