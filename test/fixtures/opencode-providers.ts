import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpenCodeError } from '../../src/adapters/opencode/client.js';
import { OpenCodeConfigFile } from '../../src/adapters/opencode/config-file.js';
import { OpenCodeProviders, type ModelInfo } from '../../src/adapters/opencode/providers.js';

export interface CatalogEntry {
  name: string;
  models: string[];
  baseURL?: string;
  package?: string;
  form?: Array<{ key: string; title: string; placeholder?: string }>;
}

interface StoredCredential {
  id: string;
  integrationID: string;
  active: boolean;
  value: Record<string, unknown> & { type: string };
}

/** DeepSeek with a key, and OpenAI to be added. */
export const CATALOG: Record<string, CatalogEntry> = {
  deepseek: { name: 'DeepSeek', models: ['deepseek-v4-flash', 'deepseek-v4-pro'] },
  openai: { name: 'OpenAI', models: ['one', 'two'] },
};

/**
 * The providers of an OpenCode as far as its HTTP API shows them: what it ships appears once it has a key,
 * and its configuration file, a real one, adds to that.
 */
export class FakeOpenCode {
  readonly directory = mkdtempSync(join(tmpdir(), 'lark-bot-opencode-'));
  readonly config = new OpenCodeConfigFile({ XDG_CONFIG_HOME: this.directory });
  readonly credentials: StoredCredential[] = [];
  /** What a trial message to a provider ends with. */
  trialError: { type: string; message: string } | undefined;
  now = 1_000_000;
  readonly providers: OpenCodeProviders;
  private nextId = 1;

  constructor(readonly catalog: Record<string, CatalogEntry> = CATALOG, { keys = ['deepseek'] }: { keys?: string[] } = {}) {
    for (const id of keys) this.store(id, { type: 'key', key: `key-of-${id}` });
    this.providers = new OpenCodeProviders({
      request: this.request,
      config: this.config,
      catalog: { readsImages: async (model) => model.includes('vision'), resellers: async () => new Map([['openai', 5]]) },
      directory: this.directory,
      location: async () => 'location',
      models: async () => this.models(),
      turnEnded: async () => this.trialError,
      now: () => this.now,
    });
  }

  dispose(): void {
    rmSync(this.directory, { recursive: true, force: true });
  }

  store(integrationID: string, value: StoredCredential['value']): void {
    for (const credential of this.credentials) if (credential.integrationID === integrationID) credential.active = false;
    this.credentials.push({ id: `cred-${String(this.nextId++)}`, integrationID, active: true, value });
  }

  private ids(): string[] {
    const written = this.config.providers();
    const keyed = this.credentials.map(({ integrationID }) => integrationID);
    return [...new Set([...Object.keys(this.catalog).filter((id) => keyed.includes(id)), ...written.keys()])]
      .filter((id) => this.catalog[id] || Object.keys(written.get(id)!.models).length > 0);
  }

  private models(): ModelInfo[] {
    const written = this.config.providers();
    return this.ids().flatMap((providerID) => {
      const shipped = this.catalog[providerID]?.models ?? [];
      return [...new Set([...shipped, ...Object.keys(written.get(providerID)?.models ?? {})])].map((id, index): ModelInfo => ({
        id, name: id, providerID, enabled: true, status: 'active', capabilities: { tools: true }, limit: { context: 1000 }, time: { released: -index },
      }));
    });
  }

  private readonly request = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const answer = (value: unknown): T => structuredClone(value) as T;
    const [route = ''] = path.split('?');
    const written = this.config.providers();
    if (route === '/api/provider') {
      return answer(this.ids().map((id) => ({
        id,
        name: written.get(id)?.name ?? this.catalog[id]?.name ?? id,
        package: written.get(id)?.package ?? this.catalog[id]?.package ?? '@ai-sdk/openai-compatible',
        settings: { baseURL: written.get(id)?.baseURL ?? this.catalog[id]?.baseURL },
      })));
    }
    if (route === '/api/model/default') {
      const [first] = this.models();
      return answer(this.defaultRoute() ?? (first ? { id: first.id, providerID: first.providerID } : null));
    }
    if (route === '/api/integration') {
      return answer([...new Set([...Object.keys(this.catalog), ...written.keys()])].map((id) => ({
        id,
        name: this.catalog[id]?.name ?? id,
        methods: [{ type: 'key', ...(this.catalog[id]?.form ? { form: this.catalog[id].form } : {}) }],
        connections: this.credentials.filter(({ integrationID }) => integrationID === id).map(() => ({ type: 'credential' })),
      })));
    }
    if (route === '/api/credential' && method === 'GET') return answer(this.credentials);
    if (route === '/api/credential') {
      const { integrationID, value } = body as StoredCredential;
      return answer(this.store(integrationID, value));
    }
    if (route.startsWith('/api/credential/') && method === 'DELETE') {
      const index = this.credentials.findIndex(({ id }) => route.endsWith(`/${id}`));
      if (index < 0) throw new OpenCodeError(404, 'not found');
      return answer(this.credentials.splice(index, 1).length);
    }
    const connect = /^\/api\/integration\/(.+)\/connect\/key$/u.exec(route);
    if (connect) {
      const { key, answer: metadata } = body as { key: string; answer: Record<string, string> };
      return answer(this.store(connect[1]!, { type: 'key', key, metadata }));
    }
    if (route === '/api/session') return answer({ id: 'trial' });
    if (route.startsWith('/api/session/trial')) return answer(null);
    throw new Error(`the fake OpenCode does not know ${method} ${path}`);
  };

  private defaultRoute(): { id: string; providerID: string } | undefined {
    const route = this.config.defaultModel();
    if (route === undefined) return undefined;
    const separator = route.indexOf('/');
    return { providerID: route.slice(0, separator), id: route.slice(separator + 1) };
  }
}
