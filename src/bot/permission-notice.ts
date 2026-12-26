import { existsSync } from 'node:fs';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { bilingualMarkdown } from '../card/i18n.js';

/** Told once to who used the bot before 0.4.0, when it still asked on its own before risky actions. */
export function permissionNoticeText(): string {
  return bilingualMarkdown(
    [
      '**权限和以前不一样了，请看一眼。**',
      '以前，高风险的操作 HailIt 会先来问你。现在 HailIt 完全照 agent 自己的设置：agent 要问的才来问你，它设成不问的会直接做。',
      '- **想收紧**：在 agent 自己的设置里，把改文件、运行命令设为先询问。',
      '- **谁能指挥这台电脑**：发 `/invite list` 看名单，用 `/invite` 增减。名单里没有写群的话，每个群第一次用时会先问你一次；放行以后，群里所有人都能指挥。',
      '- **先一律不同意**：发 `/permission deny global`，agent 来问的一律拒绝，它不用问的照做。',
    ].join('\n'),
    [
      '**Permissions work differently now. Please take a look.**',
      'HailIt used to ask you before risky actions. It now follows the settings of the agent alone: you are asked when the agent asks, and what it is set to do without asking, it does.',
      '- **To be asked more**: in the settings of the agent itself, make editing files and running commands ask first.',
      '- **Who can direct this computer**: `/invite list` shows them, `/invite` changes them. If no group is on the list, you are asked once about each group when it first wants something; everybody in a group you allow can direct the bot.',
      '- **To refuse everything for now**: `/permission deny global` refuses whatever the agent asks for; what it does without asking goes on.',
    ].join('\n'),
  );
}

export class PermissionNotice {
  private readonly due: boolean;

  /** `known` holds the chats of a bot that was in use before. Look before the bot writes it. */
  constructor(private readonly mark: string, known: string) {
    this.due = !existsSync(mark) && existsSync(known);
  }

  /** Tries again at the next start when it could not be sent. */
  async tell(send: (text: string) => Promise<unknown>): Promise<void> {
    if (this.due) await send(permissionNoticeText());
    if (!existsSync(this.mark)) await writeFileAtomic(this.mark, '{}\n');
  }
}
