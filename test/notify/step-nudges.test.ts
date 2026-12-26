import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StepNudgeStore } from '../../src/bot/step-nudge-store.js';
import { NUDGE_GAP_MS, StepNudges } from '../../src/notify/step-nudges.js';

interface Sent { method: string; url: string; data: { feed_cards?: Array<{ user_id: string; app_feed_card: Record<string, unknown>; update_fields: string[] }>; user_ids?: string[] } }

function setup() {
  const sent: Sent[] = [];
  /** The people who have the card. */
  const have = new Set<string>();
  const request = vi.fn(async ({ method, url, data }: Sent) => {
    sent.push({ method, url, data });
    if (method === 'POST') { have.add(data.user_ids![0]!); return {}; }
    const missing = !have.has(data.feed_cards![0]!.user_id);
    return { data: { failed_cards: missing ? [{ reason: '2' }] : [] } };
  });
  const quiet = new Set<string>();
  let waiting = false;
  const nudges = new StepNudges({
    request: request as never, wanted: { get: (person) => !quiet.has(person) }, locale: () => 'zh_cn', linkTo: (chat) => `https://x/${chat}`,
  });
  const watch = (people = ['ou_a']) => nudges.watch({ chatId: 'oc', people: () => people, title: '小店', waiting: () => waiting });
  const updates = () => sent.filter(({ method }) => method === 'PUT').map(({ data }) => data.feed_cards![0]!);
  return { request, sent, watch, updates, turnOff: (person: string) => { quiet.add(person); }, wait: (value: boolean) => { waiting = value; } };
}

const step = (command: string) => ({ type: 'tool_use', id: command, name: 'bash', input: { command } }) as const;

describe('StepNudges', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('makes a card for a person once and then changes it with a light notification', async () => {
    const { sent, watch, updates } = setup();
    const run = watch();
    run.handle(step('ls'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sent.map(({ method }) => method)).toEqual(['PUT', 'POST']);
    run.handle(step('pnpm test'));
    await vi.advanceTimersByTimeAsync(NUDGE_GAP_MS);
    expect(sent.map(({ method }) => method)).toEqual(['PUT', 'POST', 'PUT']);
    expect(updates().at(-1)).toMatchObject({
      user_id: 'ou_a',
      app_feed_card: { title: '小店', preview: '运行 pnpm test', status_label: { text: '进行中' }, link: { link: 'https://x/oc' }, notify: { close_notify: false } },
      update_fields: expect.arrayContaining(['3', '10', '103']),
    });
  });

  it('counts steps close together as one, the latest', async () => {
    const { watch, updates } = setup();
    const run = watch();
    for (const command of ['one', 'two', 'three']) run.handle(step(command));
    await vi.advanceTimersByTimeAsync(3_000);
    for (const command of ['four', 'five']) {
      run.handle(step(command));
      await vi.advanceTimersByTimeAsync(2_000);
    }
    expect(updates()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(NUDGE_GAP_MS);
    expect(updates().map(({ app_feed_card: card }) => card.preview)).toEqual(['运行 three', '运行 five']);
  });

  it('says silently that it waits or is over, and nothing about quick work', async () => {
    const { watch, updates, wait, sent } = setup();
    const quick = watch();
    quick.handle(step('ls'));
    await quick.finish('completed');
    await vi.advanceTimersByTimeAsync(NUDGE_GAP_MS);
    expect(sent).toEqual([]);

    const run = watch();
    wait(true);
    run.handle(step('rm x'));
    await vi.advanceTimersByTimeAsync(3_000);
    await run.finish('completed');
    expect(updates().map(({ app_feed_card: card, update_fields }) => [card.status_label, update_fields.includes('103')])).toEqual([
      [{ text: '等你', type: 'danger' }, false], [{ text: '做完了', type: 'success' }, false],
    ]);
  });

  it('is silent for the person who turned it off, and for nobody else in the same conversation', async () => {
    const { watch, updates, turnOff } = setup();
    turnOff('ou_a');
    const run = watch(['ou_a', 'ou_b']);
    run.handle(step('ls'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(updates().map(({ user_id }) => user_id)).toEqual(['ou_b']);
  });

  it('is silent when it is turned off, and pauses when Feishu refuses', async () => {
    const { watch, request, turnOff } = setup();
    request.mockRejectedValueOnce(new Error('no permission'));
    const run = watch();
    run.handle(step('one'));
    await vi.advanceTimersByTimeAsync(3_000);
    run.handle(step('two'));
    await vi.advanceTimersByTimeAsync(NUDGE_GAP_MS);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    turnOff('ou_a');
    run.handle(step('three'));
    await vi.advanceTimersByTimeAsync(NUDGE_GAP_MS);
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('StepNudgeStore', () => {
  it('is on until somebody turns it off, and remembers that', async () => {
    const root = await mkdtemp(join(tmpdir(), 'step-nudges-'));
    const store = new StepNudgeStore(join(root, 'step-nudges.json'));
    await store.load();
    expect(store.get('a')).toBe(true);
    await store.set('a', false);
    const again = new StepNudgeStore(join(root, 'step-nudges.json'));
    await again.load();
    expect([again.get('a'), again.get('b')]).toEqual([false, true]);
    await rm(root, { recursive: true });
  });
});
