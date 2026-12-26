import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '../platform/atomic-write.js';

/** `this` and `no` are about one group, `all` about every group nobody decided on. */
export type GroupChoice = 'this' | 'all' | 'no';

interface ConsentData {
  all: boolean;
  groups: Record<string, 'yes' | 'no'>;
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
    return this.data.groups[chatId] ?? (this.data.all ? 'yes' : undefined);
  }

  get all(): boolean {
    return this.data.all;
  }

  get allowed(): string[] {
    return Object.keys(this.data.groups).filter((chatId) => this.data.groups[chatId] === 'yes');
  }

  async decide(chatId: string, choice: GroupChoice): Promise<void> {
    if (choice === 'all') this.data.all = true;
    this.data.groups[chatId] = choice === 'no' ? 'no' : 'yes';
    await this.save();
  }

  /** The owner is asked again the next time somebody there wants something. */
  async forget(chatId: string | 'all'): Promise<void> {
    if (chatId === 'all') this.data = { all: false, groups: {} };
    else delete this.data.groups[chatId];
    await this.save();
  }

  private async save(): Promise<void> {
    const save = this.saving.then(() => writeFileAtomic(this.path, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 }));
    this.saving = save.catch(() => undefined);
    await save;
  }
}
