import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '../platform/atomic-write.js';

/** Conversations in which nobody wants to feel each step; everywhere else steps are announced. */
export class StepNudgeStore {
  private quiet = new Set<string>();
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  async load(): Promise<void> {
    try {
      const { quiet } = JSON.parse(await readFile(this.path, 'utf8')) as { quiet?: string[] };
      this.quiet = new Set(quiet);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  get(scope: string): boolean {
    return !this.quiet.has(scope);
  }

  async set(scope: string, on: boolean): Promise<void> {
    if (on) this.quiet.delete(scope);
    else this.quiet.add(scope);
    const save = this.saving.then(() => writeFileAtomic(this.path, `${JSON.stringify({ quiet: [...this.quiet] }, null, 2)}\n`, { mode: 0o600 }));
    this.saving = save.catch(() => undefined);
    await save;
  }
}
