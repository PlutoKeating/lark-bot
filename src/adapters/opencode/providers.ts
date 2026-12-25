import { setTimeout as delay } from 'node:timers/promises';
import { log } from '../../core/logger.js';
import { idForAddress, normalizeBaseUrl, PROVIDER_ID_PATTERN } from '../kit/address.js';
import { errorMessage } from '../kit/errors.js';
import type { ModelsDevCatalog } from '../kit/model-catalog.js';
import { readModels, type ListingProtocol } from '../kit/model-listing.js';
import type {
  AgentModelRoute,
  ModelEntry,
  OfferedModel,
  ProviderDraft,
  ProviderField,
  ProviderInput,
  ProviderManager,
  ProviderSummary,
} from '../types.js';
import { OpenCodeError, type OpenCodeClient } from './client.js';
import type { OpenCodeConfigFile, ProviderSection } from './config-file.js';

const PACKAGES: Record<ListingProtocol, string> = {
  'openai-completions': '@ai-sdk/openai-compatible',
  'openai-responses': '@ai-sdk/openai',
  'anthropic-messages': '@ai-sdk/anthropic',
};

/** Vendors release models every few days; a list this old is read again when someone looks at it. */
const LISTING_MAX_AGE_MS = 10 * 60_000;
/** Whoever opens a menu sees the last list when a new one takes longer than this. */
const LISTING_PATIENCE_MS = 3_000;
/** A provider that just failed is not asked again for every step of a dialog. */
const RETRY_AFTER_MS = 60_000;
/** OpenCode notices a change of its configuration by itself, usually within a second. */
const NOTICE_TIMEOUT_MS = 15_000;
const NOTICE_INTERVAL_MS = 200;
const TRIAL_TIMEOUT_MS = 30_000;
const KEY_REFUSED = 'check the API key';

interface ProviderInfo {
  id: string;
  name: string;
  package: string;
  settings?: { baseURL?: unknown };
}

export interface ModelInfo {
  id: string;
  name: string;
  providerID: string;
  enabled: boolean;
  status: string;
  capabilities: { tools: boolean };
  limit: { context: number };
  time: { released: number };
}

interface Integration {
  id: string;
  name: string;
  methods: Array<{ type: string; form?: Array<{ key: string; title?: string; placeholder?: string }> }>;
  connections: Array<{ type: string }>;
}

interface Credential {
  id: string;
  integrationID: string;
  active: boolean;
  value: { type: string; key?: string };
}

/** What a provider itself said it offers. */
interface Listing {
  /** The address and the key it was read with. */
  source: string;
  at: number;
  offered: string[];
  /** False when the last try got no list, which is all some providers ever give. */
  answered: boolean;
  stale?: { reason: string; since?: number };
}

interface Served {
  provider: ProviderInfo;
  /** Everything OpenCode knows of it, usable or not. */
  known: ModelInfo[];
}

export interface OpenCodeProvidersDeps {
  request: OpenCodeClient['request'];
  config: OpenCodeConfigFile;
  catalog: Pick<ModelsDevCatalog, 'readsImages' | 'resellers'>;
  /** Where a key is tried out. */
  directory: string;
  /** The query naming the directory that is asked about, once OpenCode has loaded it. */
  location(): Promise<string>;
  models(): Promise<ModelInfo[]>;
  /** Settles when a session has answered, with the error that kept it from doing so. */
  turnEnded(sessionId: string): Promise<{ type: string; message: string } | undefined>;
  now?: () => number;
}

function protocolOf({ package: name }: { package?: string }): ListingProtocol {
  if (name?.endsWith('/anthropic')) return 'anthropic-messages';
  return name?.endsWith('/openai') ? 'openai-responses' : 'openai-completions';
}

/**
 * Providers and models are what OpenCode has loaded, plus what a provider offers beyond that. Addresses and
 * models go into OpenCode's global configuration, keys into its credential store, one per provider and under its id.
 */
export class OpenCodeProviders implements ProviderManager {
  readonly protocols = Object.keys(PACKAGES);

  private readonly now: () => number;
  private readonly listings = new Map<string, Listing>();
  private readonly reading = new Map<string, { source: string; done: Promise<void> }>();
  private readonly names = new Map<string, string>();

  constructor(private readonly deps: OpenCodeProvidersDeps) {
    this.now = deps.now ?? Date.now;
  }

  async listProviders({ refresh = false }: { refresh?: boolean } = {}): Promise<ProviderSummary[]> {
    const sections = this.deps.config.providers();
    const [served, keys] = await Promise.all([this.served(), this.keys()]);
    await Promise.all(served.map((entry) => this.readListing(entry, sections.get(entry.provider.id), keys.get(entry.provider.id), refresh)));
    const set = new Set([...sections.keys(), ...keys.keys()]);
    const listed = served.map(({ provider: { id, name }, known }): ProviderSummary => {
      this.names.set(id, name);
      const listing = this.listings.get(id);
      const more = keys.has(id) ? (listing?.offered ?? []).filter((offered) => !known.some((model) => model.id === offered)) : [];
      return {
        id,
        displayName: name,
        models: [
          ...known.filter(usable)
            .sort((a, b) => b.time.released - a.time.released)
            .map((model): OfferedModel => ({ id: model.id, name: model.name })),
          ...more.map((model): OfferedModel => ({ id: model, unserved: true })),
        ],
        managed: set.has(id),
        ...(set.has(id) ? { credentialRef: id } : {}),
        ...(keys.has(id) && listing?.stale ? { stale: listing.stale } : {}),
      };
    });
    return [
      ...listed.filter(({ managed, models }) => managed || models.length > 0),
      ...[...set].filter((id) => !served.some(({ provider }) => provider.id === id)).map((id): ProviderSummary => ({
        id, displayName: sections.get(id)?.name ?? this.providerName(id), models: [], managed: true, credentialRef: id,
      })),
    ];
  }

  async availableProviders(): Promise<Array<{ id: string; name: string; fields?: ProviderField[] }>> {
    const [integrations, keys, resellers] = await Promise.all([this.integrations(), this.keys(), this.deps.catalog.resellers()]);
    const sections = this.deps.config.providers();
    return integrations
      // One that has its models written down is an address someone added, and set up already.
      .filter(({ id }) => !keys.has(id) && Object.keys(sections.get(id)?.models ?? {}).length === 0)
      .flatMap(({ id, name, methods }) => {
        const method = methods.find(({ type }) => type === 'key');
        if (method === undefined) return [];
        this.names.set(id, name);
        const fields = (method.form ?? []).map(({ key, title, placeholder }) => ({ key, title: title ?? key, placeholder: placeholder ?? '' }));
        return [{ id, name, ...(fields.length > 0 ? { fields } : {}) }];
      })
      .sort((a, b) => (resellers.get(b.id) ?? 0) - (resellers.get(a.id) ?? 0) || a.name.localeCompare(b.name));
  }

  writtenModels(): Promise<Map<string, string[]>> {
    return Promise.resolve(new Map([...this.deps.config.providers()].flatMap(([id, { models }]) => {
      const ids = Object.keys(models);
      return ids.length > 0 ? [[id, ids] as const] : [];
    })));
  }

  providerName(id: string): string {
    return this.names.get(id) ?? id;
  }

  normalizeAddress(url: string): string {
    return normalizeBaseUrl(url);
  }

  newProviderId(baseURL: string): string {
    return idForAddress(normalizeBaseUrl(baseURL), [...this.deps.config.providers().keys()]);
  }

  async connectProvider({ id, baseURL, api, models, fields }: ProviderDraft, ref: string): Promise<ProviderSummary & { problem?: string }> {
    if (baseURL !== undefined) {
      const address = normalizeBaseUrl(baseURL);
      const protocol = this.protocol(api ?? 'openai-completions');
      const key = (await this.keys()).get(ref)?.value.key;
      if (key === undefined) throw new Error('这个密钥用不了');
      // OpenCode wants its models written down; the others are read from the address whenever someone looks.
      const first = models ?? (await readModels(address, protocol, key)).slice(0, 1);
      if (first.length === 0) throw new Error('模型列表是空的');
      await this.upsertProvider({ id, displayName: new URL(address).hostname, api: protocol, baseURL: address, models: first.map((model) => ({ id: model })) });
    } else if (fields !== undefined) {
      await this.answer(id, fields);
    }
    await this.noticed(async () => (await this.served()).some(({ provider, known }) => provider.id === id && known.length > 0));
    const provider = (await this.listProviders({ refresh: true })).find((candidate) => candidate.id === id);
    if (!provider) throw new Error(`OpenCode 没有加载服务商 ${id}`);
    // A list was read with the key, so the key is good. Not every provider has one to read.
    const problem = this.listings.get(id)?.answered
      ? undefined
      : provider.stale?.reason.includes(KEY_REFUSED) ? provider.stale.reason : await this.tryOut(provider);
    return { ...provider, ...(problem === undefined ? {} : { problem }) };
  }

  async upsertProvider({ id, displayName, api, baseURL, models }: ProviderInput): Promise<void> {
    if (!PROVIDER_ID_PATTERN.test(id)) throw new Error(`provider id 必须是小写字母开头且仅含 a-z 0-9 . _ -，得到 "${id}"`);
    const known = this.deps.config.providers().get(id) !== undefined
      || (await this.integrations()).some((integration) => integration.id === id);
    if (!known) {
      if (api === undefined) throw new Error(`新增自定义 provider 必须指定 --api（${this.protocols.join(' / ')}）`);
      if (baseURL === undefined) throw new Error('新增自定义 provider 必须指定 --base-url');
      if (!models?.length) throw new Error('新增自定义 provider 至少需要一个 --model（models 不能为空）');
    }
    const existing = this.deps.config.providers().get(id)?.models ?? {};
    await this.deps.config.updateProvider(id, {
      ...(displayName === undefined ? {} : { name: displayName }),
      ...(api === undefined ? {} : { package: PACKAGES[this.protocol(api)] }),
      ...(baseURL === undefined ? {} : { baseURL: normalizeBaseUrl(baseURL) }),
      // Models that stay keep what else is written about them.
      ...(models === undefined ? {} : { models: Object.fromEntries(models.flatMap((model) => model.id in existing ? [[model.id, existing[model.id]]] : [])) }),
    });
    for (const model of models ?? []) if (!(model.id in existing)) await this.writeModel(id, model);
  }

  editableFields(id: string): ReadonlyArray<'baseURL' | 'displayName' | 'api' | 'models'> {
    // What OpenCode ships knows its own protocol.
    return this.deps.config.providers().get(id)?.package === undefined && this.names.has(id)
      ? ['baseURL', 'displayName', 'models']
      : ['baseURL', 'displayName', 'api', 'models'];
  }

  async removeProvider(id: string): Promise<boolean> {
    const written = this.deps.config.providers().has(id);
    if (written) await this.deps.config.removeProvider(id);
    return await this.removeCredential(id) || written;
  }

  removesKey(): boolean {
    return true;
  }

  async addModel(provider: string, model: ModelEntry): Promise<void> {
    if (!(await this.listProviders()).some(({ id, managed }) => id === provider && managed)) {
      throw new Error(`provider ${provider} 不存在，请先用 /provider add 创建`);
    }
    if (model.id in (this.deps.config.providers().get(provider)?.models ?? {}) && model.name === undefined && model.inputModalities === undefined) {
      throw new Error(`模型 ${model.id} 已存在于 ${provider}；如需声明它能看图，请加 --input-modalities text,image`);
    }
    await this.writeModel(provider, model);
    await this.noticed(() => this.serves({ provider, model: model.id }));
  }

  async removeModel(provider: string, model: string): Promise<boolean> {
    const models = this.deps.config.providers().get(provider)?.models ?? {};
    if (!(model in models)) return false;
    await this.deps.config.removeModel(provider, model);
    return true;
  }

  async resolveModelRoute(selection: string): Promise<AgentModelRoute | undefined> {
    const wanted = selection.trim();
    const providers = await this.listProviders();
    for (const { id, models } of providers) {
      const model = models.find((candidate) => `${id}/${candidate.id}` === wanted);
      if (model) return { provider: id, model: model.id };
    }
    const offering = providers.filter(({ models }) => models.some(({ id }) => id === wanted));
    // The provider of the default model wins when several offer it.
    const preferred = offering.length > 1 ? (await this.defaultModelSelection())?.provider : undefined;
    const provider = offering.find(({ id }) => id === preferred) ?? offering[0];
    return provider && { provider: provider.id, model: wanted };
  }

  async useModel(selection: string, admin: boolean): Promise<AgentModelRoute | undefined> {
    const route = await this.resolveModelRoute(selection);
    if (!route || await this.serves(route)) return route;
    if (!admin) throw new Error(`${route.model} 是新模型，请管理员先选用一次`);
    await this.writeModel(route.provider, { id: route.model });
    if (await this.noticed(() => this.serves(route))) return route;
    await this.deps.config.removeModel(route.provider, route.model);
    throw new Error(`OpenCode 还不能使用 ${route.model}，请选其他模型`);
  }

  async routeOf(selection: string): Promise<AgentModelRoute | undefined> {
    const served = await this.served();
    const separator = selection.indexOf('/');
    const provider = selection.slice(0, separator);
    if (separator > 0 && served.some((entry) => entry.provider.id === provider)) return { provider, model: selection.slice(separator + 1) };
    const fallback = await this.defaultModelSelection();
    if (fallback?.model === selection) return fallback;
    const owner = served.find(({ known }) => known.some((model) => model.id === selection && usable(model)));
    return owner && { provider: owner.provider.id, model: selection };
  }

  resolveRuntimeModelRoute(selection: string): Promise<AgentModelRoute | undefined> {
    return this.routeOf(selection);
  }

  async defaultModelSelection(): Promise<AgentModelRoute | undefined> {
    const model = await this.deps.request<{ id: string; providerID: string } | null>('GET', `/api/model/default?${await this.deps.location()}`);
    return model ? { provider: model.providerID, model: model.id } : undefined;
  }

  async setDefaultModel(selection: string): Promise<AgentModelRoute> {
    const route = await this.useModel(selection, true);
    if (!route) throw new Error(`没有找到模型 ${selection}`);
    await this.deps.config.setDefaultModel(`${route.provider}/${route.model}`);
    return route;
  }

  credentialNameFor(provider: string): string {
    return provider;
  }

  validateCredentialRef(ref: string): void {
    if (!PROVIDER_ID_PATTERN.test(ref) && !this.names.has(ref)) throw new Error(`非法凭据引用名：${ref}（应为服务商 id，如 deepseek）`);
  }

  async listCredentialRefs(): Promise<string[]> {
    return [...(await this.keys()).keys()];
  }

  async hasCredential(ref: string): Promise<boolean> {
    if ((await this.keys()).has(ref)) return true;
    return (await this.integrations()).some(({ id, connections }) => id === ref && connections.length > 0);
  }

  async setCredential(ref: string, value: string): Promise<void> {
    this.validateCredentialRef(ref);
    if (value.length === 0) throw new Error('凭据值不能为空');
    const before = await this.storedKeys(ref);
    await this.deps.request('POST', '/api/credential', {
      integrationID: ref,
      label: 'lark-bot',
      // An account id that belongs to the key stays with it.
      value: { ...before.find(({ active }) => active)?.value, type: 'key', key: value },
    });
    await this.remove(before);
  }

  async removeCredential(ref: string): Promise<boolean> {
    const stored = (await this.credentials()).filter(({ integrationID }) => integrationID === ref);
    await this.remove(stored);
    return stored.length > 0;
  }

  /** Store the key again together with what else the provider asks for. */
  private async answer(id: string, fields: Record<string, string>): Promise<void> {
    const before = await this.storedKeys(id);
    const key = before.find(({ active }) => active)?.value.key;
    await this.deps.request('POST', `/api/integration/${id}/connect/key?${await this.deps.location()}`, { key, answer: fields });
    await this.remove(before);
  }

  private async writeModel(provider: string, { id, name, inputModalities }: ModelEntry): Promise<void> {
    const address = this.deps.config.providers().get(provider)?.baseURL
      ?? (await this.served()).find((entry) => entry.provider.id === provider)?.provider.settings?.baseURL;
    const input = inputModalities
      ?? (await this.deps.catalog.readsImages(id, typeof address === 'string' ? address : undefined) ? ['text', 'image'] : ['text']);
    await this.deps.config.setModel(provider, id, { ...(name === undefined ? {} : { name }), input });
  }

  private async readListing(
    { provider: { id, package: name, settings } }: Served,
    section: ProviderSection | undefined,
    credential: Credential | undefined,
    refresh: boolean,
  ): Promise<void> {
    const key = credential?.value.key;
    if (key === undefined || typeof settings?.baseURL !== 'string') return;
    const address = settings.baseURL;
    const source = `${address} ${credential!.id}`;
    const last = this.listings.get(id);
    const known = last?.source === source ? last : undefined;
    if (!refresh && known && this.now() - known.at < (known.stale ? RETRY_AFTER_MS : LISTING_MAX_AGE_MS)) return;
    if (this.reading.get(id)?.source !== source) {
      const done = readModels(address, protocolOf({ package: name }), key).then(
        (offered) => { this.listings.set(id, { source, at: this.now(), offered, answered: true }); },
        (error: unknown) => {
          const reason = errorMessage(error);
          log.info('models', 'listing-failed', { provider: id, error: reason });
          // What OpenCode ships has a list anyway; there only a refused key is worth a word.
          const matters = section?.baseURL !== undefined || reason.includes(KEY_REFUSED);
          const since = last && (last.stale ? last.stale.since : last.at);
          this.listings.set(id, {
            source, at: this.now(), offered: last?.offered ?? [], answered: false,
            ...(matters ? { stale: { reason, ...(since === undefined ? {} : { since }) } } : {}),
          });
        },
      ).finally(() => this.reading.delete(id));
      this.reading.set(id, { source, done });
    }
    const { done } = this.reading.get(id)!;
    await (refresh || !known ? done : Promise.race([done, delay(LISTING_PATIENCE_MS, undefined, { ref: false })]));
  }

  /** One short message shows whether a key works where the provider has no list to ask for. */
  private async tryOut({ id, models }: ProviderSummary): Promise<string | undefined> {
    const model = models.find(({ unserved }) => !unserved);
    if (model === undefined) return undefined;
    const session = await this.deps.request<{ id: string }>('POST', '/api/session', {
      location: { directory: this.deps.directory },
      model: { providerID: id, id: model.id },
      permissions: [{ action: '*', resource: '*', effect: 'deny' }],
    });
    try {
      const ended = this.deps.turnEnded(session.id);
      await this.deps.request('POST', `/api/session/${session.id}/prompt`, { text: 'Reply with OK.' });
      return (await Promise.race([ended, delay(TRIAL_TIMEOUT_MS, { message: 'no answer yet' }, { ref: false })]))?.message;
    } finally {
      await this.deps.request('DELETE', `/api/session/${session.id}`);
    }
  }

  private async serves({ provider, model }: AgentModelRoute): Promise<boolean> {
    return (await this.served()).some((entry) => entry.provider.id === provider && entry.known.some((known) => known.id === model && usable(known)));
  }

  /** Whether OpenCode has taken over a change of its configuration. */
  private async noticed(check: () => Promise<boolean>): Promise<boolean> {
    const deadline = Date.now() + NOTICE_TIMEOUT_MS;
    while (!await check()) {
      if (Date.now() >= deadline) return false;
      await delay(NOTICE_INTERVAL_MS);
    }
    return true;
  }

  private async served(): Promise<Served[]> {
    const [providers, models] = await Promise.all([
      this.deps.request<ProviderInfo[]>('GET', `/api/provider?${await this.deps.location()}`),
      this.deps.models(),
    ]);
    return providers.map((provider) => ({ provider, known: models.filter(({ providerID }) => providerID === provider.id) }));
  }

  private async integrations(): Promise<Integration[]> {
    return this.deps.request<Integration[]>('GET', `/api/integration?${await this.deps.location()}`);
  }

  private credentials(): Promise<Credential[]> {
    return this.deps.request<Credential[]>('GET', '/api/credential');
  }

  /** The key in use of each provider that has one. */
  private async keys(): Promise<Map<string, Credential>> {
    return new Map((await this.credentials()).filter(({ active, value }) => active && value.type === 'key').map((entry) => [entry.integrationID, entry]));
  }

  private async storedKeys(id: string): Promise<Credential[]> {
    return (await this.credentials()).filter(({ integrationID, value }) => integrationID === id && value.type === 'key');
  }

  private async remove(credentials: readonly Credential[]): Promise<void> {
    for (const { id } of credentials) {
      await this.deps.request('DELETE', `/api/credential/${id}`).catch((error: unknown) => {
        // Someone removed it on the computer meanwhile.
        if (!(error instanceof OpenCodeError && error.status === 404)) throw error;
      });
    }
  }

  private protocol(api: string): ListingProtocol {
    if (!(api in PACKAGES)) throw new Error(`不支持的 API 协议 "${api}"，可选：${this.protocols.join(' / ')}`);
    return api as ListingProtocol;
  }
}

/** Without tools a model cannot work on code. */
function usable({ enabled, capabilities, status }: ModelInfo): boolean {
  return enabled && capabilities.tools && status !== 'deprecated';
}
