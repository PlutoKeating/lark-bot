import type { Envelope } from './seal.js';

const REQUEST_MS = 20_000;
/** The relay answers sooner when something arrives. */
const WAIT_SECONDS = 50;

export class RelayError extends Error {
  constructor(readonly status: number, readonly retryAfterMs?: number) {
    super(`relay answered ${status}`);
  }

  /** The other side ended the pairing, or the relay never heard of it. */
  get over(): boolean {
    return [401, 404, 410].includes(this.status);
  }
}

/** The mailbox between the two sides. HailIt only calls out, so the computer opens no port. */
export class Relay {
  constructor(private readonly address: string, private readonly token: string, private readonly fetcher: typeof fetch = fetch) {}

  join(key: string, hello: Envelope): Promise<void> {
    return this.call('POST', '/join', { key, hello });
  }

  async receive(signal: AbortSignal): Promise<Envelope[]> {
    const response = await this.request('GET', `/inbox?wait=${WAIT_SECONDS}`, undefined, AbortSignal.any([signal, AbortSignal.timeout(WAIT_SECONDS * 1000 + REQUEST_MS)]));
    const { items } = await response.json() as { items: Envelope[] };
    return items;
  }

  done(id: string): Promise<void> {
    return this.call('DELETE', `/inbox/${encodeURIComponent(id)}`);
  }

  send(envelope: Envelope): Promise<void> {
    return this.call('POST', '/outbox', envelope);
  }

  leave(): Promise<void> {
    return this.call('DELETE', '');
  }

  private async call(method: string, path: string, body?: object): Promise<void> {
    await (await this.request(method, path, body, AbortSignal.timeout(REQUEST_MS))).arrayBuffer();
  }

  private async request(method: string, path: string, body: object | undefined, signal: AbortSignal): Promise<Response> {
    const response = await this.fetcher(`${this.address}${path}`, {
      method, signal, redirect: 'error',
      headers: { authorization: `Bearer ${this.token}`, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    if (response.ok) return response;
    await response.arrayBuffer();
    const after = Number(response.headers.get('retry-after'));
    throw new RelayError(response.status, after > 0 ? after * 1000 : undefined);
  }
}
