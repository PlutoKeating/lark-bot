import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JellitLink, type HandedTask, type JellitDeps } from '../../src/jellit/link.js';
import { readInvitation } from '../../src/jellit/seal.js';
import { jellitSide } from '../fixtures/jellit.js';

const chat = { person: 'ou_me', chatId: 'oc_me', scope: 'oc_me' };
const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function setup(overrides: Partial<JellitDeps> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'jellit-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const jellit = jellitSide();
  let asked = 0;
  const deps = {
    file: join(root, 'jellit.json'),
    ask: vi.fn(async (_task: HandedTask) => `om_${++asked}`), settle: vi.fn(async () => undefined), begin: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined), onUnpaired: vi.fn(async () => undefined), fetcher: jellit.fetcher as unknown as typeof fetch, stepGapMs: 5, retryMs: [5], ...overrides,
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

  it('stops work that was called off while it was being prepared, the moment it starts', async () => {
    const { jellit, deps, link } = await setup();
    jellit.put(task('t1'));
    await vi.waitFor(() => expect(states(jellit.updates, 't1')).toEqual(['waiting']));
    await link.decide('t1', true, 'ou_me');
    jellit.put({ type: 'stop', task: 't1' });
    await vi.waitFor(() => expect(states(jellit.updates, 't1')).toEqual(['waiting', 'working', 'stopped']));
    expect(deps.stop).not.toHaveBeenCalled();
    await link.started('om_1', { runId: 'r1', workspaceCwd: '/x', stop: async () => undefined });
    expect(deps.stop).toHaveBeenCalledWith('r1', expect.objectContaining(chat));
  });

  it('does not begin what ran out before the person answered', async () => {
    let now = Date.now();
    const { jellit, deps, link } = await setup({ now: () => now });
    jellit.put(task('t1'));
    await vi.waitFor(() => expect(states(jellit.updates, 't1')).toEqual(['waiting']));
    now += 120_000;
    expect(await link.decide('t1', true, 'ou_me')).toMatchObject({ state: 'stopped' });
    expect(deps.begin).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(states(jellit.updates, 't1')).toEqual(['waiting', 'stopped']));
  });

  it('takes a task once, refuses expired, malformed and foreign ones and more than a few at a time', async () => {
    const { jellit, deps } = await setup();
    jellit.putRaw({ id: 'x', box: Buffer.alloc(60).toString('base64url') });
    jellit.putRaw({ id: 'y', box: 7 } as never);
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

  it('stays paired when the relay is away or wrong for a while, and still says what it had to', async () => {
    const { jellit, link, deps } = await setup();
    jellit.mistake(503, 503, 503, 503, 503, 503, 410, 410, 410, 410, 503, 401, 404, 410, 410);
    jellit.put(task('t1'));
    await vi.waitFor(() => expect(states(jellit.updates, 't1')).toEqual(['waiting']));
    expect(link.paired).toBeDefined();
    expect(deps.onUnpaired).not.toHaveBeenCalled();
  });

  it('keeps how a task ended, also over a restart', async () => {
    const { jellit, link, deps } = await setup();
    for (const id of ['yes', 'no']) jellit.put(task(id));
    await vi.waitFor(() => expect(states(jellit.updates, 'no')).toEqual(['waiting']));
    await link.decide('no', false, 'ou_me');
    await link.decide('yes', true, 'ou_me');
    await link.ended('om_1', 'completed', 'the letter is written');
    const { tasks } = JSON.parse(await readFile(deps.file, 'utf8')) as { tasks: HandedTask[] };
    expect(tasks).toMatchObject([
      { id: 'yes', state: 'done', seq: 3, last: { result: 'the letter is written' } },
      { id: 'no', state: 'declined', seq: 2, last: { at: expect.any(String) as string } },
    ]);
  });

  it('says the latest again when asked, without asking the person or working again', async () => {
    const { jellit, link, deps, make } = await setup();
    jellit.put(task('t1'));
    await vi.waitFor(() => expect(states(jellit.updates, 't1')).toEqual(['waiting']));
    jellit.put({ type: 'report', task: 't1' });
    await vi.waitFor(() => expect(states(jellit.updates, 't1')).toEqual(['waiting', 'waiting']));
    await link.decide('t1', true, 'ou_me');
    await link.ended('om_1', 'completed', 'the letter is written');
    await vi.waitFor(() => expect(states(jellit.updates, 't1').at(-1)).toBe('done'));
    link.stop();
    await make().start(() => undefined);
    const since = jellit.updates.length;
    for (const id of ['t1', 't1', 'never', 7]) jellit.put({ type: 'report', task: id });
    await vi.waitFor(() => expect(jellit.updates).toHaveLength(since + 3));
    const [first, second, unknown] = jellit.updates.slice(since);
    expect(first).toEqual(jellit.updates[since - 1]);
    expect(first).toMatchObject({ seq: 3, state: 'done', result: 'the letter is written' });
    expect(second).toEqual(first);
    expect(unknown).toEqual({ type: 'unknown', task: 'never' });
    expect(deps.ask).toHaveBeenCalledTimes(1);
    expect(deps.begin).toHaveBeenCalledTimes(1);
  });

  it('does not keep asking a relay that is turned off, and still hears a stop there', async () => {
    const { jellit, link, deps } = await setup({ retryMs: [100] });
    jellit.put(task('t1'));
    await vi.waitFor(() => expect(states(jellit.updates, 't1')).toEqual(['waiting']));
    jellit.close();
    const before = jellit.checks;
    await new Promise((resolve) => { setTimeout(resolve, 350); });
    expect(jellit.checks - before).toBeLessThan(6);
    jellit.put({ type: 'stop', task: 't1' });
    await vi.waitFor(() => expect(deps.settle).toHaveBeenCalled());
    expect(link.paired).toBeDefined();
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
