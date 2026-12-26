import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JellitLink, type HandedTask, type JellitDeps } from '../../src/jellit/link.js';
import { newKeys, readInvitation, relayToken, Seal, type Envelope } from '../../src/jellit/seal.js';

const chat = { person: 'ou_me', chatId: 'oc_me', scope: 'oc_me' };
const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** JellIt and its relay, as the contract describes them. */
function jellitSide() {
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
  let wake = (): void => {};
  const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname, origin } = new URL(String(input));
    expect(origin).toBe('https://relay.example');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${relayToken({ secret, channel })}`);
    if (down) throw new TypeError('fetch failed');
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
      while (inbox.length === 0 && !init?.signal?.aborted && !gone) {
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
    setDown: (value: boolean) => { down = value; },
  };
}

async function setup(overrides: Partial<JellitDeps> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'jellit-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const jellit = jellitSide();
  let asked = 0;
  const deps = {
    file: join(root, 'jellit.json'),
    ask: vi.fn(async (_task: HandedTask) => `om_${++asked}`), settle: vi.fn(async () => undefined), begin: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined), onUnpaired: vi.fn(async () => undefined), fetcher: jellit.fetcher as unknown as typeof fetch, stepGapMs: 5, ...overrides,
  };
  const make = (): JellitLink => {
    const link = new JellitLink(deps);
    cleanups.push(() => link.stop());
    return link;
  };
  const link = make();
  await link.pair(readInvitation(jellit.code)!, chat, 'Claude Code');
  return { jellit, deps, link, make };
}

const task = (id: string, more: object = {}) => ({
  type: 'task', task: { id, title: '给小林回信', what: '写一封回信，说周五可以。', expires_at: new Date(Date.now() + 60_000).toISOString(), ...more },
});
const states = (updates: Array<Record<string, unknown>>, id: string) => updates.filter((update) => update.task === id).map(({ state }) => state);

describe('JellitLink', () => {
  it('asks the person first, then works and reports steps and the result', async () => {
    const { jellit, deps, link } = await setup();
    expect(jellit.updates[0]).toMatchObject({ type: 'hello', agent: 'Claude Code' });
    jellit.put(task('t1'));
    await vi.waitFor(() => expect(states(jellit.updates, 't1')).toEqual(['waiting']));
    expect(deps.ask).toHaveBeenCalledWith(expect.objectContaining({ title: '给小林回信' }), expect.objectContaining(chat));
    expect(deps.begin).not.toHaveBeenCalled();

    expect(await link.decide('t1', true, 'ou_somebody_else')).toBeUndefined();
    await link.decide('t1', true, 'ou_me');
    expect(deps.begin).toHaveBeenCalledOnce();
    expect(await link.decide('t1', true, 'ou_me')).toBeUndefined();

    link.started('om_1', { runId: 'r1', workspaceCwd: '/x', stop: async () => undefined });
    link.step('om_1', { type: 'tool_use', id: 'x', name: 'bash', input: { command: 'ls' } }, () => '看看目录');
    await vi.waitFor(() => expect(jellit.updates.at(-1)).toMatchObject({ state: 'working', step: '看看目录' }));
    await link.ended('om_1', 'completed', '信写好了');
    await vi.waitFor(() => expect(jellit.updates.at(-1)).toMatchObject({ state: 'done', result: '信写好了' }));
    const numbers = jellit.updates.filter((update) => update.task === 't1').map(({ seq }) => seq);
    expect(numbers).toEqual([1, 2, 3, 4]);
    // The relay never sees what it is about.
    expect(jellit.stored.join('')).not.toMatch(/回信|目录|Claude/u);
  });

  it('stops when asked, also before the work began, and nothing changes that afterwards', async () => {
    const { jellit, deps, link } = await setup();
    jellit.put(task('t1'));
    await vi.waitFor(() => expect(deps.ask).toHaveBeenCalled());
    await vi.waitFor(() => expect(states(jellit.updates, 't1')).toEqual(['waiting']));
    await link.decide('t1', true, 'ou_me');
    link.started('om_1', { runId: 'r1', workspaceCwd: '/x', stop: async () => undefined });
    jellit.put({ type: 'stop', task: 't1' });
    await vi.waitFor(() => expect(deps.stop).toHaveBeenCalledWith('r1', expect.anything()));
    expect(link.calledOff('om_1')).toBe(true);
    await link.ended('om_1', 'completed', 'too late');
    await vi.waitFor(() => expect(states(jellit.updates, 't1')).toEqual(['waiting', 'working', 'stopped']));
  });

  it('takes a task once, refuses expired, malformed and foreign ones and more than a few at a time', async () => {
    const { jellit, deps } = await setup();
    jellit.putRaw({ id: 'x', box: Buffer.alloc(60).toString('base64url') });
    jellit.put(task('long', { what: 'x'.repeat(4001) }));
    jellit.put(task('old', { expires_at: '2020-01-01T00:00:00Z' }));
    for (const id of ['a', 'a', 'b', 'c', 'd', 'e', 'f']) jellit.put(task(id));
    await vi.waitFor(() => expect(states(jellit.updates, 'f')).toEqual(['declined']));
    expect(states(jellit.updates, 'old')).toEqual(['stopped']);
    expect(states(jellit.updates, 'long')).toEqual([]);
    expect(deps.ask).toHaveBeenCalledTimes(5);
  });

  it('keeps what it has to say while the relay is away, also over a restart', async () => {
    const { jellit, link, make, deps } = await setup();
    jellit.put(task('t1'));
    await vi.waitFor(() => expect(states(jellit.updates, 't1')).toEqual(['waiting']));
    jellit.setDown(true);
    await link.decide('t1', true, 'ou_me');
    link.stop();
    expect(await readFile(deps.file, 'utf8')).toContain('"unsent": [\n    {');
    jellit.setDown(false);
    await make().start(() => 'stopped');
    await vi.waitFor(() => expect(states(jellit.updates, 't1')).toEqual(['waiting', 'working', 'stopped']));
  });

  it('forgets everything when either side ends it', async () => {
    const { jellit, link, deps } = await setup();
    jellit.end();
    await vi.waitFor(() => expect(deps.onUnpaired).toHaveBeenCalled());
    expect(link.paired).toBeUndefined();
    await expect(readFile(deps.file)).rejects.toThrow();
  });
});

describe('readInvitation', () => {
  it('accepts only a complete one with an encrypted relay', () => {
    const { code } = jellitSide();
    const change = (value: object) => `jellit-hailit-1.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(code.split('.')[1]!, 'base64url').toString()) as object, ...value })).toString('base64url')}`;
    expect(readInvitation(code)).toMatchObject({ name: '小李的 JellIt' });
    for (const bad of [change({ relay: 'http://relay.example' }), change({ key: 'short' }), change({ channel: '../x' }), 'jellit-hailit-1.abc', '你好']) {
      expect(readInvitation(bad)).toBeUndefined();
    }
  });
});
