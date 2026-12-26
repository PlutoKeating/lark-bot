import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Document, isMap, isSeq, parseDocument, Scalar, stringify, type ScalarTag, type YAMLMap } from 'yaml';
import type { AgentModelRoute } from '../../types.js';

/** dsh rows that decide which models exist and which one is the default. */
export const MODEL_ROWS = ['llm-deepseek', 'llm-pi-ai', 'agent-default-model'] as const;
type ModelRow = (typeof MODEL_ROWS)[number];
export type ModelSettings = Partial<Record<ModelRow, Record<string, unknown>>>;

/** Profiles that lark-bot and dsh-lark-bot generate; what is in them only repeats these settings. */
export const MANAGED_PROFILES: readonly string[] = [
  'lark-bot-sdk', 'lark-bot-safe-sdk', 'lark-bot-safe', 'dsh-lark-sdk', 'dsh-lark-safe-sdk', 'dsh-lark-acp',
];

/** What dsh uses as it is shipped. */
export const SHIPPED_DEFAULT: AgentModelRoute = { provider: 'deepseek-official', model: 'deepseek-flash' };

/** A `!!js` value, which dsh evaluates when it loads the row; the bridge only carries it. */
class JsExpression {
  constructor(readonly source: string) {}
}

const jsTag: ScalarTag = {
  tag: 'tag:yaml.org,2002:js',
  identify: (value) => value instanceof JsExpression,
  resolve: (source) => new JsExpression(source),
  createNode: (_schema, value) => {
    const node = new Scalar(value);
    node.tag = 'tag:yaml.org,2002:js';
    return node;
  },
  stringify: (node) => (node.value as JsExpression).source,
};
const YAML_OPTIONS = { customTags: [jsTag] };

/** One item of a dsh patch list. */
export type PatchRow = Record<string, unknown>;

/** Serialize a dsh patch list, `!!js` values included. */
export function stringifyRows(rows: readonly PatchRow[]): string {
  return stringify(rows, YAML_OPTIONS);
}

export function stringifyModelRows(settings: ModelSettings): string {
  return stringifyRows(Object.entries(settings).map(([id, config]) => ({ id, config })));
}

const PATCH_FILE = 'cordis.patch.yml';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function parse(text: string | undefined, path: string): Document | undefined {
  if (text === undefined || text.trim().length === 0) return undefined;
  const document = parseDocument(text, { ...YAML_OPTIONS, logLevel: 'error' });
  if (document.errors.length > 0) {
    throw new Error(`invalid dsh config at ${path}: ${document.errors.map((e) => e.message).join('; ')}`);
  }
  return document.contents === null ? undefined : document;
}

/** Items of a dsh patch file; `!!js` values survive `stringifyRows`. */
export function readPatchRows(path: string): PatchRow[] {
  const rows: unknown = parse(readText(path), path)?.toJS();
  return Array.isArray(rows) ? rows.filter(isRecord) : [];
}

/** Override rows of one patch list, i.e. top-level items that name an existing entry. */
function overrides(document: Document | undefined): Map<string, YAMLMap> {
  const rows = new Map<string, YAMLMap>();
  if (!document || !isSeq(document.contents)) return rows;
  for (const item of document.contents.items) {
    if (isMap(item) && typeof item.get('id') === 'string' && item.has('config')) {
      rows.set(item.get('id') as string, item);
    }
  }
  return rows;
}

function configOf(document: Document, row: YAMLMap): Record<string, unknown> {
  const node = row.get('config', true);
  const value: unknown = (node as { toJS(doc: Document): unknown }).toJS(document);
  return isRecord(value) ? value : {};
}

/**
 * Model configuration as dsh 0.3 stores it.
 *
 * Every layer is a whole-row override, weakest first: a `settings.yaml` left by
 * dsh before 0.3 and not imported yet, each user profile's `cordis.patch.yml`
 * (the Models page of that profile writes there), and the home-level
 * `cordis.patch.yml` that applies to all profiles. The bridge only reads them,
 * so that its own profile has the models people set up in dsh.
 */
export class DshSettingsStore {
  private readonly homePatch: string;
  private readonly legacyFile: string;

  constructor(private readonly dshHome: string) {
    this.homePatch = join(dshHome, PATCH_FILE);
    this.legacyFile = join(dshHome, 'settings.yaml');
  }

  /** User profile patches, least recently edited first so the newest choice wins. */
  private profilePatches(): string[] {
    const root = join(this.dshHome, 'profiles');
    let names: string[];
    try {
      names = readdirSync(root);
    } catch {
      return [];
    }
    return names
      .filter((name) => !MANAGED_PROFILES.includes(name))
      .map((name) => join(root, name, PATCH_FILE))
      .flatMap((path) => {
        const stat = statSync(path, { throwIfNoEntry: false });
        return stat ? [{ path, modified: stat.mtimeMs }] : [];
      })
      .sort((a, b) => a.modified - b.modified)
      .map(({ path }) => path);
  }

  /** Rows a managed profile must carry itself; dsh applies the home layer on top. */
  inherited(): ModelSettings {
    const settings: ModelSettings = {};
    const legacy = parse(readText(this.legacyFile), this.legacyFile)?.toJS() as unknown;
    for (const id of MODEL_ROWS) {
      const section = isRecord(legacy) ? legacy[id] : undefined;
      if (isRecord(section)) settings[id] = section;
    }
    for (const path of this.profilePatches()) this.apply(settings, path);
    return settings;
  }

  effective(): ModelSettings {
    const settings = this.inherited();
    this.apply(settings, this.homePatch);
    return settings;
  }

  private apply(settings: ModelSettings, path: string): void {
    const document = parse(readText(path), path);
    const rows = overrides(document);
    for (const id of MODEL_ROWS) {
      const row = rows.get(id);
      if (row) settings[id] = configOf(document!, row);
    }
  }

  /** Changes whenever a runtime would have to restart to see newer settings. */
  revision(): string {
    return JSON.stringify(this.effective());
  }

  /** The default model somebody set; undefined when dsh decides. */
  defaultModel(): AgentModelRoute | undefined {
    const { provider, model } = this.effective()['agent-default-model'] ?? {};
    return typeof provider === 'string' && typeof model === 'string' ? { provider, model } : undefined;
  }

  /** Names of the environment variables the configured providers take their keys from. */
  keyVariables(): string[] {
    const { 'llm-deepseek': deepseek, 'llm-pi-ai': others } = this.effective();
    const sections = [deepseek, ...Object.values(isRecord(others?.providers) ? others.providers : {})];
    return sections.flatMap((section) => isRecord(section) && typeof section.apiKeyEnv === 'string' ? [section.apiKeyEnv] : []);
  }
}
