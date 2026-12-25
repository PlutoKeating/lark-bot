import { mkdir } from 'node:fs/promises';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyEdits, modify, parse, type JSONPath, type ParseError } from 'jsonc-parser';
import { withFileLock, writeFileAtomic } from '../../platform/atomic-write.js';

/** The names OpenCode reads, the one that counts most first. */
const NAMES = ['opencode.jsonc', 'opencode.json', 'config.json'];

type Json = Record<string, unknown>;

/** A provider in the user's configuration, in the words of OpenCode 2. */
export interface ProviderSection {
  name?: string;
  package?: string;
  baseURL?: string;
  models: Record<string, unknown>;
}

/** OpenCode 1 called these differently, and OpenCode 2 still reads them; one provider is never in both. */
const LAYOUTS = [
  { root: 'providers', package: 'package', settings: 'settings' },
  { root: 'provider', package: 'npm', settings: 'options' },
] as const;

function record(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Json : {};
}

function optional<K extends string>(key: K, value: unknown): { [name in K]?: string } {
  return typeof value === 'string' ? { [key]: value } as { [name in K]?: string } : {};
}

export function configDirectory(environment: NodeJS.ProcessEnv): string {
  return environment.OPENCODE_CONFIG_DIR || join(environment.XDG_CONFIG_HOME || join(environment.HOME ?? homedir(), '.config'), 'opencode');
}

/** The global configuration of OpenCode. People write it by hand as well, so their comments and order stay. */
export class OpenCodeConfigFile {
  private readonly directory: string;

  constructor(environment: NodeJS.ProcessEnv) {
    this.directory = configDirectory(environment);
  }

  providers(): Map<string, ProviderSection> {
    const found = new Map<string, ProviderSection>();
    for (const file of this.files()) {
      const content = this.read(file);
      for (const layout of LAYOUTS) {
        for (const [id, value] of Object.entries(record(content[layout.root]))) {
          const section = record(value);
          if (!found.has(id)) {
            found.set(id, {
              ...optional('name', section.name),
              ...optional('package', section[layout.package]),
              ...optional('baseURL', record(section[layout.settings]).baseURL),
              models: record(section.models),
            });
          }
        }
      }
    }
    return found;
  }

  /** Set the given parts of a provider and leave every other one as it is. */
  async updateProvider(id: string, change: Partial<ProviderSection>): Promise<void> {
    const { file, layout } = this.placeOf(id);
    const at = [layout.root, id];
    await this.edit(file, [
      ...(change.name === undefined ? [] : [[[...at, 'name'], change.name] as const]),
      ...(change.package === undefined ? [] : [[[...at, layout.package], change.package] as const]),
      ...(change.baseURL === undefined ? [] : [[[...at, layout.settings, 'baseURL'], change.baseURL] as const]),
      ...(change.models === undefined ? [] : [[[...at, 'models'], change.models] as const]),
    ]);
  }

  async setModel(provider: string, id: string, { name, input }: { name?: string; input: readonly string[] }): Promise<void> {
    const { file, layout } = this.placeOf(provider);
    const at = [layout.root, provider, 'models', id];
    await this.edit(file, [
      ...(name === undefined ? [] : [[[...at, 'name'], name] as const]),
      ...(layout.root === 'providers'
        ? [[[...at, 'capabilities'], { tools: true, input, output: ['text'] }] as const]
        : [[[...at, 'modalities'], { input, output: ['text'] }] as const, [[...at, 'tool_call'], true] as const]),
    ]);
  }

  async removeProvider(id: string): Promise<void> {
    const { file, layout } = this.placeOf(id);
    await this.edit(file, [[[layout.root, id], undefined]]);
  }

  async removeModel(provider: string, id: string): Promise<void> {
    const { file, layout } = this.placeOf(provider);
    await this.edit(file, [[[layout.root, provider, 'models', id], undefined]]);
  }

  /** The default model as `provider/model`, where the user set one. */
  defaultModel(): string | undefined {
    return this.files().map((file) => this.read(file).model).find((model) => typeof model === 'string');
  }

  async setDefaultModel(route: string): Promise<void> {
    const file = this.files().find((candidate) => 'model' in this.read(candidate)) ?? this.main();
    await this.edit(file, [[['model'], route]]);
  }

  private files(): string[] {
    return NAMES.map((name) => join(this.directory, name)).filter((file) => existsSync(file));
  }

  private main(): string {
    return this.files()[0] ?? join(this.directory, 'opencode.json');
  }

  /** Where a provider is written down, or where a new one goes. */
  private placeOf(id: string): { file: string; layout: (typeof LAYOUTS)[number] } {
    for (const file of this.files()) {
      const content = this.read(file);
      const layout = LAYOUTS.find(({ root }) => id in record(content[root]));
      if (layout) return { file, layout };
    }
    return { file: this.main(), layout: LAYOUTS[0] };
  }

  private read(file: string): Json {
    const errors: ParseError[] = [];
    const content: unknown = parse(readFileSync(file, 'utf8'), errors, { allowTrailingComma: true });
    // An edit of a file that OpenCode cannot read either could only make it worse.
    if (errors.length > 0) throw new Error(`OpenCode 的配置文件有语法错误，请先在电脑上改好：${file}`);
    return record(content);
  }

  private async edit(path: string, changes: ReadonlyArray<readonly [at: ReadonlyArray<JSONPath[number]>, value: unknown]>): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    // People keep such files in a repository and link them here.
    const file = existsSync(path) ? realpathSync(path) : path;
    await withFileLock(file, async () => {
      let text = existsSync(file) ? readFileSync(file, 'utf8') : '{}\n';
      for (const [at, value] of changes) {
        text = applyEdits(text, modify(text, [...at], value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }));
      }
      await writeFileAtomic(file, text, { mode: existsSync(file) ? statSync(file).mode & 0o777 : 0o600 });
    });
  }
}
