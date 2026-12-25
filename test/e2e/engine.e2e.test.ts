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

  it('adds a provider from the menus of the card with nothing but a key, and talks to its model', async () => {
    const since = shown.length;
    await say('/config');
    await choose(await appears('添加服务商', since), '添加服务商');
    await choose(await appears('用哪家的模型？', since), 'DeepSeek');
    const form = await appears('"cmd":"secret-submit"', since);
    await press(form, (value) => value.cmd === 'secret-submit', { secret: 'right-key' });
    await appears('已添加 DeepSeek', since);
    expect(shown.join('\n')).not.toContain('right-key');

    const again = shown.length;
    await say('/model');
    await choose(await appears('切换模型', again), 'brand-new');
    const asked = model.keys.length;
    await say('use it');
    await appears('tok0 tok1 tok2', again);
    expect(model.keys.slice(asked)).toContain('Bearer right-key');
    expect(model.keys.slice(asked)).not.toContain('Bearer x');
  }, 60_000);

  it('answers a message', async () => {
    const since = shown.length;
    await say('hello there');
    await appears('tok0 tok1 tok2', since);
    expect(model.seen.some((text) => text.includes('hello there'))).toBe(true);
  }, 30_000);

  it('holds a command until its plan and then the command itself were approved in the chat', async () => {
    const command = 'CALL shell {"command":"echo made > made.txt && cat made.txt","description":"write"} END';
    const since = shown.length;
    await say(command);
    await appears('tok0 tok1 tok2', since);
    expect(model.seen.at(-1)).toContain('[policy-denial layer=plan-gate]');
    expect(existsSync(join(root, 'project', 'made.txt'))).toBe(false);

    const again = shown.length;
    await say(`CALL lark_request_plan_approval {"task":"Make a file","summary":"Creates made.txt","plan":"1. write made.txt"} END THEN ${command}`);
    const card = await appears('"cmd":"plan-submit"', again);
    expect(card).toContain('Creates made.txt');
    await press(card, (value) => value.cmd === 'plan-submit' && value.decision === 'approved');
    const approval = await appears('"cmd":"approve"', again);
    expect(approval).toContain('made.txt');
    expect(existsSync(join(root, 'project', 'made.txt'))).toBe(false);
    await press(approval, (value) => value.cmd === 'approve' && value.outcome === 'allow');
    await vi.waitFor(() => expect(existsSync(join(root, 'project', 'made.txt'))).toBe(true), { timeout: 15_000 });
    await appears('tok0 tok1 tok2', again);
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

  it('lets another agent go on in the same chat, with the same approvals, and returns to the first', async () => {
    // What is handed over holds everything said so far, and the model follows every CALL it reads.
    const before = shown.length;
    await say('/new');
    await say('the word is heron');
    await appears('tok0 tok1 tok2', before);
    const since = shown.length;
    await say('/agent use dsh');
    await appears('DeepSeek Harness', since);
    await say(`CALL lark_request_plan_approval {"task":"Make another","summary":"Creates second.txt","plan":"1. write it"} END THEN CALL bash {"command":"echo two > second.txt","description":"write"} END`);
    const plan = await appears('"cmd":"plan-submit"', since);
    // The new agent knows what was said to the one before, and the rules of the bot.
    expect(model.systems.at(-1)).toContain('lark_request_plan_approval');
    expect(model.seen.some((text) => text.includes('the word is heron') && text.includes('Make another'))).toBe(true);
    await press(plan, (value) => value.cmd === 'plan-submit' && value.decision === 'approved');
    const approval = await appears('"cmd":"approve"', since);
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
