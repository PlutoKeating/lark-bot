import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '../platform/atomic-write.js';

/** `this` and `no` are about one group, `all` about every group nobody decided on. */
export type GroupChoice = 'this' | 'all' | 'no';

export interface HeldMessage {
  chatId: string;
  messageId: string;
  threadId?: string;
  senderId: string;
  senderName?: string;
  content: string;
  createTime: number;
}

/** A group the owner is being asked about, with what waits for the answer. */
export interface WaitingGroup<T extends HeldMessage> {
  chatId: string;
  name?: string | undefined;
  members?: number | undefined;
  held: T[];
  /** Whose answer is awaited; missing while the question has not reached anybody. */
  owner?: string;
  cardId?: string | undefined;
  /** People who know that their messages wait, and those who know that no more fit. */
  told: string[];
  full: string[];
}

interface ConsentData {
  all: boolean;
  /** `ask` sets a group apart that is to be asked about although all others are allowed. */
  groups: Record<string, 'yes' | 'no' | 'ask'>;
  waiting?: Record<string, WaitingGroup<HeldMessage>>;
}

/** In which groups the owner lets everybody direct this computer, for bots without an allowlist of groups. */
export class GroupConsent {
  private data: ConsentData = { all: false, groups: {} };
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  async load(): Promise<void> {
    try {
      this.data = JSON.parse(await readFile(this.path, 'utf8')) as ConsentData;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  /** Undefined while the owner has not been asked, or has not answered. */
  of(chatId: string): 'yes' | 'no' | undefined {
    const known = this.data.groups[chatId] ?? (this.data.all ? 'yes' : undefined);
    return known === 'ask' ? undefined : known;
  }

  get all(): boolean {
    return this.data.all;
  }

  get allowed(): string[] {
    return Object.keys(this.data.groups).filter((chatId) => this.data.groups[chatId] === 'yes');
  }

  get refused(): string[] {
    return Object.keys(this.data.groups).filter((chatId) => this.data.groups[chatId] === 'no');
  }

  /** Kept across restarts; call `save` after a change. */
  get waiting(): Record<string, WaitingGroup<HeldMessage>> {
    return this.data.waiting ??= {};
  }

  async decide(chatId: string, choice: GroupChoice): Promise<void> {
    if (choice === 'all') {
      this.data.all = true;
      this.data.groups = Object.fromEntries(Object.entries(this.data.groups).filter(([, known]) => known !== 'ask'));
    }
    this.data.groups[chatId] = choice === 'no' ? 'no' : 'yes';
    await this.save();
  }

  /** Takes an answer back. While all groups are allowed this one is shut; otherwise the owner is asked again. */
  async forget(chatId: string | 'all'): Promise<void> {
    if (chatId === 'all') {
      this.data.all = false;
      this.data.groups = {};
    } else if (this.data.all) this.data.groups[chatId] = this.of(chatId) === 'yes' ? 'no' : 'ask';
    else delete this.data.groups[chatId];
    await this.save();
  }

  async save(): Promise<void> {
    const save = this.saving.then(() => writeFileAtomic(this.path, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 }));
    this.saving = save.catch(() => undefined);
    await save;
  }
}
