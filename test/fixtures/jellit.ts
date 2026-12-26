import { expect, vi } from 'vitest';
import { newKeys, relayToken, Seal, type Envelope } from '../../src/jellit/seal.js';

/** JellIt and its relay, as the contract describes them. */
export function jellitSide() {
  const { publicKey, privateKey } = newKeys();
  const secret = Buffer.alloc(32, 7).toString('base64url');
  const channel = 'channel_0123456789';
  const code = `jellit-hailit-1.${Buffer.from(JSON.stringify({ relay: 'https://relay.example/v1/agent', channel, key: publicKey, secret, name: '小李的 JellIt' })).toString('base64url')}`;
  const inbox: Envelope[] = [];
  const updates: Array<Record<string, unknown>> = [];
  const stored: string[] = [];
  let seal: Seal | undefined;
  let gone = false;
  let down = false;
  let closed = false;
  let checks = 0;
  const wrong: number[] = [];
  let wake = (): void => {};
  const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname, origin } = new URL(String(input));
    expect(origin).toBe('https://relay.example');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${relayToken({ secret, channel })}`);
    if (down) throw new TypeError('fetch failed');
    const mistaken = wrong.shift();
    if (mistaken !== undefined) return new Response('', { status: mistaken });
    if (gone) return new Response('', { status: 410 });
    const route = `${init?.method} ${pathname.replace(`/v1/agent/${channel}`, '')}`;
    if (init?.body) stored.push(String(init.body));
    if (route === 'POST /join') {
      const { key, hello } = JSON.parse(String(init!.body)) as { key: string; hello: Envelope };
      seal = new Seal(channel, privateKey, key, secret);
      updates.push(seal.open('to-jellit', hello) as Record<string, unknown>);
      return new Response('');
    }
    if (route === 'GET /inbox') {
      checks += 1;
      while (!closed && inbox.length === 0 && !init?.signal?.aborted && !gone && wrong.length === 0) {
        await new Promise<void>((resolve) => { wake = resolve; init!.signal!.addEventListener('abort', () => resolve(), { once: true }); });
      }
      init?.signal?.throwIfAborted();
      return gone ? new Response('', { status: 410 }) : Response.json({ items: inbox });
    }
    if (route.startsWith('DELETE /inbox/')) {
      inbox.splice(inbox.findIndex(({ id }) => route.endsWith(id)), 1);
      return new Response(null, { status: 204 });
    }
    if (route === 'POST /outbox') {
      updates.push(seal!.open('to-jellit', JSON.parse(String(init!.body)) as Envelope) as Record<string, unknown>);
      return new Response('', { status: 202 });
    }
    gone = true;
    return new Response(null, { status: 204 });
  });
  return {
    code, fetcher, updates, stored,
    put: (content: object) => { inbox.push(seal!.close('to-hailit', content)); wake(); },
    putRaw: (envelope: Envelope) => { inbox.push(envelope); wake(); },
    end: () => { gone = true; wake(); },
    /** Answers the next requests with these instead, whatever they ask. */
    mistake: (...answers: number[]) => { wrong.push(...answers); wake(); },
    /** Turned off for everybody: letters come at once or not at all. */
    close: () => { closed = true; wake(); },
    get checks() { return checks; },
    setDown: (value: boolean) => { down = value; },
  };
}
