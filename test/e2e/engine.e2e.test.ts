import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LarkChannel, NormalizedMessage } from '@larksuite/channel';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startBridgeEngine, type BridgeEngine } from '../../src/cli/commands/run.js';
import { loadRuntimeEnv } from '../../src/config/env.js';
import { startFakeModel, type FakeModel } from '../fixtures/fake-model.js';
import { useDshHome } from '../fixtures/dsh-home.js';
import { jellitSide } from '../fixtures/jellit.js';
import { useOpenCodeHome } from '../fixtures/opencode-home.js';

type Handler = (event: unknown) => Promise<unknown>;

/** A chat message to the whole bot: engine, tools, the real `opencode` and the real `dsh`; only Feishu and the model are stand-ins. */
describe.runIf(process.env.LARK_BOT_E2E === '1')('the bot with the real agent', () => {
  let root: string;
  let model: FakeModel;
  let engine: BridgeEngine;
  const handlers: Record<string, Handler> = {};
  /** Everything the chat shows, oldest first; a card's later states follow its first. */
  const shown: string[] = [];
  const files: unknown[] = [];
  const toOwner: string[] = [];
  let count = 0;

  const show = (content: unknown): { messageId: string } => {
    count += 1;
    if (content && typeof content === 'object' && 'file' in content) files.push(content);
    shown.push(JSON.stringify(content));
    return { messageId: `om_${count}` };
  };
  const channel = {
    rawClient: {
      im: { v1: { chat: { get: async () => ({ data: {} }) } } },
      request: async ({ url }: { url: string }) => ({ data: url.includes('/applications/') ? { app: { owner: { owner_id: 'ou_owner' } } } : {} }),
    },
    on: (next: Record<string, Handler>) => Object.assign(handlers, next),
    updatePolicy: () => undefined,
    connect: async () => undefined,
    disconnect: async () => undefined,
    send: async (chatId: string, content: unknown) => {
      if (chatId === 'ou_owner') toOwner.push(JSON.stringify(content));
      return show(content);
    },
    updateCard: async (_messageId: string, card: object) => { show(card); },
    recallMessage: async () => undefined,
    addReaction: async () => 'reaction',
    removeReaction: async () => undefined,
  } as unknown as LarkChannel;

  const say = async (content: string): Promise<void> => {
    count += 1;
    const message: NormalizedMessage = {
      messageId: `om_in_${count}`, chatId: 'oc_private', chatType: 'p2p', senderId: 'ou_owner', content,
      rawContentType: 'text', resources: [], mentions: [], mentionAll: false, mentionedBot: false, createTime: Date.now(),
    };
    await handlers.message!(message);
  };
  const appears = (text: string, since: number): Promise<string> => vi.waitFor(() => {
    const found = shown.slice(since).find((entry) => entry.includes(text));
    if (found === undefined) throw new Error(`"${text}" is not in the chat:\n${shown.slice(since).join('\n').slice(-3_000)}`);
    return found;
  }, { timeout: 20_000, interval: 50 });
  const nodesOf = (card: string): Array<Record<string, unknown>> => {
    const nodes: Array<Record<string, unknown>> = [];
    JSON.parse(card, (_key, node: unknown) => {
      if (node && typeof node === 'object') nodes.push(node as Record<string, unknown>);
      return node;
    });
    return nodes;
  };
  const act = (action: object) => handlers.cardAction!({ chatId: 'oc_private', messageId: 'om_card', operator: { openId: 'ou_owner' }, action });
  /** Press the button of the card whose value matches. */
  const press = async (card: string, matches: (value: Record<string, unknown>) => boolean, formValue?: Record<string, string>): Promise<void> => {
    const values = nodesOf(card).filter((node) => 'cmd' in node);
    const value = values.find(matches);
    if (value === undefined) throw new Error(`no such button: ${JSON.stringify(values)}`);
    await act({ value, formValue });
  };
  /** Pick the entry of a dropdown that a person reads as `label`. */
  const choose = async (card: string, label: string): Promise<void> => {
    for (const menu of nodesOf(card).filter(({ tag }) => tag === 'select_static')) {
      const found = (menu.options as Array<{ value: string }>).find((option) => JSON.stringify(option).includes(`"${label}"`));
      if (!found) continue;
      const value = nodesOf(JSON.stringify(menu)).find((node) => 'cmd' in node);
      await act({ tag: 'select_static', option: found.value, value });
      return;
    }
    throw new Error(`no dropdown offers "${label}"`);
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'lark-bot-engine-'));
    model = await startFakeModel();
    await Promise.all([mkdir(join(root, 'project')), useOpenCodeHome(root, model.url), useDshHome(root, model.url)]);
    await writeFile(join(root, 'project', 'report.txt'), 'all good');
    // A bot that was in use before 0.4.0.
    await mkdir(join(root, 'bot', 'profiles', 'default'), { recursive: true });
    await writeFile(join(root, 'bot', 'profiles', 'default', 'scopes.json'), '{"entries":{}}');
    engine = await startBridgeEngine({
      env: loadRuntimeEnv({
        LARK_BOT_HOME: join(root, 'bot'), LARK_BOT_APP_ID: 'cli_test', LARK_BOT_APP_SECRET: 'secret',
        LARK_BOT_WORKSPACE: join(root, 'project'), LARK_BOT_OPENCODE_COMMAND: process.env.LARK_BOT_OPENCODE_COMMAND ?? 'opencode',
        LARK_BOT_DSH_COMMAND: process.env.LARK_BOT_DSH_COMMAND ?? 'dsh',
      }),
      profileName: 'default',
      allowOnboarding: false,
      createChannel: () => channel,
    });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
    await model.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it('tells the owner of an earlier version, before anything else, that permissions work differently now', () => {
    expect(toOwner).toHaveLength(1);
    expect(shown[0]).toBe(toOwner[0]);
    expect(toOwner[0]).toContain('/invite list');
  });

  it('starts with the first agent, and switches agent and model from the cards', async () => {
    const since = shown.length;
    await say('hello');
    await appears('tok0 tok1 tok2', since);
    expect(model.offered.at(-1)).toContain('bash');
    await say('/agent default opencode');
    await appears('OpenCode', since);

    const again = shown.length;
    await say('/model');
    await choose(await appears('切换模型', again), 'other');
    await say('use it');
    await appears('tok0 tok1 tok2', again);
    expect(model.models.at(-1)).toBe('other');
  }, 60_000);

  it('answers a message', async () => {
    const since = shown.length;
    await say('hello there');
    await appears('tok0 tok1 tok2', since);
    expect(model.seen.some((text) => text.includes('hello there'))).toBe(true);
  }, 30_000);

  it('keeps a message that failed, and one tap tries it again', async () => {
    const since = shown.length;
    model.refusing = true;
    await say('the word is lapwing');
    const card = await appears('/jobs retry ', since);
    expect(card).toContain('refused for now');
    model.refusing = false;
    const asked = model.seen.length;
    await vi.waitFor(async () => {
      await press(card, ({ line }) => typeof line === 'string' && line.startsWith('/jobs retry '));
      await appears('tok0 tok1 tok2', since);
    }, { timeout: 20_000 });
    expect(model.seen.slice(asked).filter((text) => text.includes('lapwing'))).toHaveLength(1);
  }, 60_000);

  it('does what somebody approved in JellIt once they say so here too, and tells JellIt how it went', async () => {
    const jellit = jellitSide();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) =>
      String(input).startsWith('https://relay.example/') ? jellit.fetcher(input, init) : real(input, init));
    const task = (id: string, what: string) => jellit.put({
      type: 'task', task: { id, title: 'Tidy up', what, expires_at: new Date(Date.now() + 3_600_000).toISOString() },
    });
    const states = (id: string) => jellit.updates.filter((update) => update.task === id).map(({ state }) => state);

    await say(jellit.code);
    await vi.waitFor(() => expect(jellit.updates[0]).toMatchObject({ type: 'hello' }), { timeout: 10_000 });
    let since = shown.length;
    task('no', 'the word is ostrich');
    await press(await appears('the word is ostrich', since), ({ line }) => line === '/jellit skip no');
    await vi.waitFor(() => expect(states('no')).toEqual(['waiting', 'declined']), { timeout: 10_000 });

    since = shown.length;
    task('yes', 'the word is kingfisher');
    const card = await appears('the word is kingfisher', since);
    expect(model.seen.some((text) => text.includes('kingfisher'))).toBe(false);
    await press(card, ({ line }) => line === '/jellit do yes');
    await vi.waitFor(() => expect(states('yes').at(-1)).toBe('done'), { timeout: 20_000 });
    expect(jellit.updates.at(-1)).toMatchObject({ result: expect.stringContaining('tok0 tok1 tok2') as string });
    expect(model.seen.some((text) => text.includes('kingfisher'))).toBe(true);
    expect(model.seen.some((text) => text.includes('ostrich'))).toBe(false);
    expect(jellit.stored.join()).not.toContain('kingfisher');

    // Two at once are two turns, each reported by itself, and a message written meanwhile joins neither.
    since = shown.length;
    task('first', 'the word is plover');
    task('second', 'the word is dunlin');
    const cards = [await appears('the word is plover', since), await appears('the word is dunlin', since)];
    await Promise.all([press(cards[0]!, ({ line }) => line === '/jellit do first'), press(cards[1]!, ({ line }) => line === '/jellit do second')]);
    await vi.waitFor(() => expect([states('first').at(-1), states('second').at(-1)]).toEqual(['done', 'done']), { timeout: 30_000 });
    expect(model.seen.some((text) => text.includes('plover') && text.includes('dunlin'))).toBe(false);

    // Called off while it waits for its turn, it is never begun.
    await say('/concurrency 1');
    since = shown.length;
    await say('SLOW');
    await vi.waitFor(() => expect(model.seen.at(-1)).toContain('SLOW'), { timeout: 15_000 });
    task('late', 'the word is whimbrel');
    await press(await appears('the word is whimbrel', since), ({ line }) => line === '/jellit do late');
    jellit.put({ type: 'stop', task: 'late' });
    await vi.waitFor(() => expect(states('late').at(-1)).toBe('stopped'), { timeout: 10_000 });
    const called = shown.length;
    await appears('tok39', since);
    await say('the word is curlew');
    await vi.waitFor(() => expect(model.seen.some((text) => text.includes('curlew'))).toBe(true), { timeout: 20_000 });
    await appears('tok0 tok1 tok2', called);
    expect(model.seen.some((text) => text.includes('whimbrel'))).toBe(false);
    expect(shown.slice(called).filter((entry) => entry.includes('whimbrel'))).toEqual([]);
    // Work that is stopped after it began says so in the chat.
    expect(shown.slice(called).filter((entry) => entry.includes('⏹'))).toEqual([]);
    await say('/concurrency default');

    // JellIt has been told that it failed, so there is nothing to try again here.
    since = shown.length;
    task('bad', 'the word is godwit');
    await press(await appears('the word is godwit', since), ({ line }) => line === '/jellit do bad');
    model.refusing = true;
    await vi.waitFor(() => expect(states('bad').at(-1)).toBe('failed'), { timeout: 20_000 });
    model.refusing = false;
    expect(await appears('refused for now', since)).not.toContain('/jobs retry');
    await say('/jellit off');
    vi.unstubAllGlobals();
  }, 120_000);

  it('asks in the chat what the agent asks, and no more once the rest of the turn is allowed', async () => {
    const make = (file: string) => `CALL shell {"command":"echo made > ${file}","description":"write"} END`;
    const since = shown.length;
    await say(`${make('one.txt')} THEN ${make('two.txt')}`);
    const approval = await appears('"cmd":"approve"', since);
    expect(approval).toContain('one.txt');
    expect(existsSync(join(root, 'project', 'one.txt'))).toBe(false);
    await press(approval, (value) => value.cmd === 'approve' && value.outcome === 'allow-turn');
    await vi.waitFor(() => expect(existsSync(join(root, 'project', 'two.txt'))).toBe(true), { timeout: 15_000 });
    await appears('tok0 tok1 tok2', since);
    expect(new Set(shown.slice(since).join('').match(/approval-[0-9a-f]{32}/gu)).size).toBe(1);

    const again = shown.length;
    await say(make('three.txt'));
    await press(await appears('"cmd":"approve"', again), (value) => value.cmd === 'approve' && value.outcome === 'reject');
    await appears('tok0 tok1 tok2', again);
    expect(existsSync(join(root, 'project', 'three.txt'))).toBe(false);
  }, 60_000);

  it('sends a file with a tool of the bridge', async () => {
    const since = shown.length;
    await say('CALL lark_send_file {"path":"report.txt"} END');
    await vi.waitFor(() => expect(files).toHaveLength(1), { timeout: 15_000 });
    await appears('tok0 tok1 tok2', since);
    expect(model.seen.some((text) => text.includes('File sent: report.txt'))).toBe(true);
  }, 40_000);

  it('puts a question of the agent into the chat and hands the answer back', async () => {
    const since = shown.length;
    await say('CALL lark_ask_user {"task":"Pick a colour","background":"Two fit.","question":"Which colour?","options":["Red","Blue"]} END');
    const card = await appears('"cmd":"question-submit"', since);
    expect(card).toContain('Which colour?');
    await press(card, (value) => value.cmd === 'question-submit' && value.answer === 'option-1');
    await vi.waitFor(() => expect(model.seen.some((text) => text.includes('User answered') && text.includes('Blue'))).toBe(true), { timeout: 15_000 });
    await appears('tok0 tok1 tok2', since);
  }, 40_000);

  it('lets another agent go on in the same chat, with the same approvals, and returns to the first', async () => {
    // What is handed over holds everything said so far, and the model follows every CALL it reads.
    const before = shown.length;
    await say('/new');
    await say('the word is heron');
    await appears('tok0 tok1 tok2', before);
    const since = shown.length;
    await say('/agent use dsh');
    await appears('DeepSeek Harness', since);
    await say('CALL bash {"command":"echo two > second.txt","description":"Make another"} END');
    const approval = await appears('"cmd":"approve"', since);
    // The new agent knows what was said to the one before.
    expect(model.seen.some((text) => text.includes('the word is heron') && text.includes('Make another'))).toBe(true);
    expect(approval).toContain('second.txt');
    await press(approval, (value) => value.cmd === 'approve' && value.outcome === 'allow');
    await vi.waitFor(() => expect(existsSync(join(root, 'project', 'second.txt'))).toBe(true), { timeout: 15_000 });
    await appears('tok0 tok1 tok2', since);

    await say('/agent use opencode');
    await say('back again');
    await vi.waitFor(() => {
      expect(model.offered.at(-1)).toContain('shell');
      expect(model.seen.some((text) => text.includes('Make another') && text.includes('back again'))).toBe(true);
    }, { timeout: 20_000 });
    await say('/stop');
  }, 90_000);
});
