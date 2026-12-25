import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LarkChannel, NormalizedMessage } from '@larksuite/channel';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startBridgeEngine, type BridgeEngine } from '../../src/cli/commands/run.js';
import { loadRuntimeEnv } from '../../src/config/env.js';
import { startFakeModel, type FakeModel } from '../fixtures/fake-model.js';
import { useOpenCodeHome } from '../fixtures/opencode-home.js';

type Handler = (event: unknown) => Promise<unknown>;

/** A chat message to the whole bot: engine, tools and the real `opencode`; only Feishu and the model are stand-ins. */
describe.runIf(process.env.LARK_BOT_E2E === '1')('the bot with the real agent', () => {
  let root: string;
  let model: FakeModel;
  let engine: BridgeEngine;
  const handlers: Record<string, Handler> = {};
  /** Everything the chat shows, oldest first; a card's later states follow its first. */
  const shown: string[] = [];
  const files: unknown[] = [];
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
    send: async (_chatId: string, content: unknown) => show(content),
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
  /** Press the button of the latest card whose value matches. */
  const press = async (card: string, matches: (value: Record<string, unknown>) => boolean, formValue?: Record<string, string>): Promise<void> => {
    const values: Array<Record<string, unknown>> = [];
    JSON.parse(card, (_key, node: unknown) => {
      if (node && typeof node === 'object' && 'cmd' in node) values.push(node as Record<string, unknown>);
      return node;
    });
    const value = values.find(matches);
    if (value === undefined) throw new Error(`no such button: ${JSON.stringify(values)}`);
    await handlers.cardAction!({ chatId: 'oc_private', messageId: 'om_card', operator: { openId: 'ou_owner' }, action: { value, formValue } });
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'lark-bot-engine-'));
    model = await startFakeModel();
    await Promise.all([mkdir(join(root, 'project')), useOpenCodeHome(root, model.url)]);
    await writeFile(join(root, 'project', 'report.txt'), 'all good');
    engine = await startBridgeEngine({
      env: loadRuntimeEnv({
        LARK_BOT_HOME: join(root, 'bot'), LARK_BOT_APP_ID: 'cli_test', LARK_BOT_APP_SECRET: 'secret',
        LARK_BOT_WORKSPACE: join(root, 'project'), LARK_BOT_OPENCODE_COMMAND: process.env.LARK_BOT_OPENCODE_COMMAND ?? 'opencode',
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

  it('connects a provider with a key from the chat and starts using its newest model', async () => {
    const since = shown.length;
    await say('/provider');
    const isAction = (action: string) => (value: Record<string, unknown>) => value.cmd === 'provider' && value.action === action;
    await press(await appears('"action":"find"', since), isAction('find'), { answer: 'deepseek' });
    const form = await appears('"action":"save"', since);
    await press(form, isAction('save'), { key: 'wrong-key' });
    await appears('不认这个 key', since);
    await press(form, isAction('save'), { key: 'right-key' });
    await appears('DeepSeek 已连接', since);
    expect(shown.join('\n')).not.toMatch(/wrong-key|right-key/u);
    const asked = model.keys.length;
    await say('use it');
    await appears('tok0 tok1 tok2', since);
    expect(model.keys.slice(asked)).toContain('Bearer right-key');
    expect(model.keys.slice(asked)).not.toContain('Bearer x');
  }, 60_000);

  it('answers a message', async () => {
    const since = shown.length;
    await say('hello there');
    await appears('tok0 tok1 tok2', since);
    expect(model.seen.some((text) => text.includes('hello there'))).toBe(true);
  }, 30_000);

  it('asks in the chat before a command runs, and runs it once allowed', async () => {
    const since = shown.length;
    await say('CALL shell {"command":"echo made > made.txt && cat made.txt","description":"write"} END');
    const card = await appears('"cmd":"approve"', since);
    expect(card).toContain('made.txt');
    const answered = model.seen.length;
    await press(card, (value) => value.cmd === 'approve' && value.outcome === 'allow');
    await vi.waitFor(() => expect(model.seen.slice(answered).join('\n')).toContain('made'), { timeout: 15_000 });
    await appears('tok0 tok1 tok2', since);
  }, 40_000);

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
});
