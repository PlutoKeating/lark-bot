import type { AgentProvider, AgentService, AgentServices, ServiceConnection } from '../types.js';
import type { OpenCodeClient } from './client.js';

interface Integration {
  id: string;
  name: string;
  methods: Array<{ type: string; form?: Array<{ key: string; title?: string; placeholder?: string }> }>;
  /** Stored keys, the one in use first. */
  connections: Array<{ type: string; id: string }>;
}

export interface OpenCodeServicesDeps {
  request: OpenCodeClient['request'];
  /** Where a key is tried out. */
  directory: string;
  /** The query naming the directory that is asked about, once OpenCode has loaded it. */
  location(): Promise<string>;
  providers(): Promise<AgentProvider[]>;
  /** Settles once OpenCode has turned to another key. */
  keyInUse(): Promise<unknown>;
  /** Settles when a session has answered, with the error that kept it from doing so. */
  turnEnded(sessionId: string): Promise<{ type: string; message: string } | undefined>;
}

const SWITCH_TIMEOUT_MS = 10_000;
const TRIAL_TIMEOUT_MS = 30_000;

/** Keys of model services, kept in OpenCode's own credential store. */
export class OpenCodeServices implements AgentServices {
  constructor(private readonly deps: OpenCodeServicesDeps) {}

  async list(): Promise<AgentService[]> {
    const all = await this.deps.request<Integration[]>('GET', `/api/integration?${await this.deps.location()}`);
    return all.flatMap(({ id, name, methods, connections }) => {
      const method = methods.find(({ type }) => type === 'key');
      if (method === undefined) return [];
      const fields = (method.form ?? []).map(({ key, title, placeholder }) => ({ key, title: title ?? key, placeholder: placeholder ?? '' }));
      return [{ id, name, connected: storedKeys(connections).length > 0, fields }];
    });
  }

  async connect(id: string, key: string, fields: Record<string, string>): Promise<ServiceConnection> {
    const where = await this.deps.location();
    const before = await this.storedKeys(id);
    const inUse = this.deps.keyInUse();
    await this.deps.request('POST', `/api/integration/${id}/connect/key?${where}`, {
      key, ...(Object.keys(fields).length > 0 ? { answer: fields } : {}),
    });
    await Promise.race([inUse, after(SWITCH_TIMEOUT_MS, undefined)]);
    const result = await this.tryOut(id);
    const added = (await this.storedKeys(id)).filter((stored) => !before.includes(stored));
    if (result.ok) await this.remove(before);
    else {
      await this.remove(added);
      if (before[0] !== undefined) await this.deps.request('POST', `/api/credential/${before[0]}/activate`);
    }
    return result;
  }

  async disconnect(id: string): Promise<void> {
    await this.remove(await this.storedKeys(id));
  }

  /** One short message in a session of its own takes the way every later message will take. */
  private async tryOut(id: string): Promise<ServiceConnection> {
    const model = (await this.deps.providers()).find((provider) => provider.id === id)?.models[0];
    if (model === undefined) return { ok: true };
    const session = await this.deps.request<{ id: string }>('POST', '/api/session', {
      location: { directory: this.deps.directory },
      model: { providerID: id, id: model.id },
      permissions: [{ action: '*', resource: '*', effect: 'deny' }],
    });
    try {
      const ended = this.deps.turnEnded(session.id);
      await this.deps.request('POST', `/api/session/${session.id}/prompt`, { text: 'Reply with OK.' });
      const error = await Promise.race([ended, after(TRIAL_TIMEOUT_MS, { type: 'timeout', message: 'no answer yet' })]);
      if (error === undefined) return { ok: true };
      return error.type === 'provider.auth' ? { ok: false } : { ok: true, problem: error.message };
    } finally {
      await this.deps.request('DELETE', `/api/session/${session.id}`);
    }
  }

  private async storedKeys(id: string): Promise<string[]> {
    const { connections } = await this.deps.request<Integration>('GET', `/api/integration/${id}?${await this.deps.location()}`);
    return storedKeys(connections);
  }

  private async remove(credentials: readonly string[]): Promise<void> {
    for (const credential of credentials) await this.deps.request('DELETE', `/api/credential/${credential}`);
  }
}

function after<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => { setTimeout(resolve, ms, value).unref(); });
}

function storedKeys(connections: Integration['connections']): string[] {
  return connections.filter(({ type }) => type === 'credential').map(({ id }) => id);
}
