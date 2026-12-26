import { readFile } from 'node:fs/promises';
import { log } from '../core/logger.js';
import { writeFileAtomic } from '../platform/atomic-write.js';

/** Where a store keeps one value for each conversation. */
export type ScopeValues<T> = Pick<Map<string, T>, 'get' | 'set' | 'delete'>;

/** The small choices people make for a conversation, kept over restarts in one file. */
export class ScopeSettings {
  private readonly sections = new Map<string, Map<string, unknown>>();
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  async load(): Promise<void> {
    try {
      const data = JSON.parse(await readFile(this.path, 'utf8')) as Record<string, Record<string, unknown>>;
      for (const [name, values] of Object.entries(data)) this.sections.set(name, new Map(Object.entries(values)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  values<T>(name: string): ScopeValues<T> {
    let values = this.sections.get(name) as Map<string, T> | undefined;
    if (values === undefined) this.sections.set(name, values = new Map<string, T>());
    const kept = values;
    return {
      get: (scope) => kept.get(scope),
      set: (scope, value) => { kept.set(scope, value); this.save(); return kept; },
      delete: (scope) => { const had = kept.delete(scope); if (had) this.save(); return had; },
    };
  }

  flush(): Promise<void> {
    return this.saving;
  }

  private save(): void {
    this.saving = this.saving
      .then(() => writeFileAtomic(this.path, `${JSON.stringify(
        Object.fromEntries([...this.sections].map(([name, values]) => [name, Object.fromEntries(values)])), null, 2,
      )}\n`, { mode: 0o600 }))
      .catch((error: unknown) => { log.fail('scope-settings', error); });
  }
}
