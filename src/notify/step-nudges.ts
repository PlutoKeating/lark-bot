import { createHash } from 'node:crypto';
import type { AgentEvent } from '../adapters/types.js';
import type { StepNudgeStore } from '../bot/step-nudge-store.js';
import type { CardLocale } from '../card/i18n.js';
import { clip } from '../card/kit.js';
import { oneLine } from '../card/task-context.js';
import { toolGlance } from '../card/tool-text.js';
import { log } from '../core/logger.js';

/** Steps closer together than this are felt as one: the latest of them. */
export const NUDGE_GAP_MS = 15_000;
/** Work that is over sooner is answered before anybody could look up. */
const FIRST_NUDGE_MS = 3_000;
/** Long enough to know whether the step has to be allowed first. */
const SETTLE_MS = 1_000;
/** After Feishu refused a card, before trying again. */
const PAUSE_MS = 10 * 60_000;
const MAX_TITLE = 60;
const MAX_PREVIEW = 120;
/** Feishu's names for the parts of a card an update changes. */
const TITLE = '1';
const PREVIEW = '3';
const STATUS_LABEL = '10';
const SHOWN_TIME = '101';
const SORT_TIME = '102';
const NOTIFY = '103';

type State = 'working' | 'waiting' | 'completed' | 'failed' | 'interrupted';

const LABELS: Record<State, { zh: string; en: string; type: string }> = {
  working: { zh: '进行中', en: 'Working', type: 'primary' },
  waiting: { zh: '等你', en: 'Needs you', type: 'danger' },
  completed: { zh: '做完了', en: 'Done', type: 'success' },
  failed: { zh: '没做完', en: 'Failed', type: 'danger' },
  interrupted: { zh: '已停止', en: 'Stopped', type: 'secondary' },
};

type Request = (options: { method: string; url: string; params: object; data: object }) => Promise<{ data?: { failed_cards?: unknown[] } }>;

export interface NudgedRun {
  scope: string;
  chatId: string;
  /** Who is told: the people whose messages the run works on. */
  people: () => Iterable<string>;
  /** The project, or whatever else tells this conversation from others. */
  title: string;
  /** Whether the work waits for a person now. */
  waiting: () => boolean;
}

export interface StepNudgesDeps {
  request: Request;
  wanted: Pick<StepNudgeStore, 'get'>;
  locale: () => CardLocale;
  /** Opens the conversation when the card is tapped. */
  linkTo: (chatId: string) => string;
}

/**
 * Lets people feel that the work goes on without a message for each step. Feishu keeps one card per person and
 * conversation in the message list; changing it can give the light notification of a message, and leaves nothing
 * behind in the chat.
 */
export class StepNudges {
  private pausedUntil = 0;

  constructor(private readonly deps: StepNudgesDeps) {}

  watch(run: NudgedRun): RunNudges {
    return new RunNudges(
      run.waiting,
      () => Date.now() >= this.pausedUntil && this.deps.wanted.get(run.scope),
      this.deps.locale,
      (change) => this.show(run, change),
    );
  }

  private async show(run: NudgedRun, { preview, state, felt }: Change): Promise<void> {
    const label = LABELS[state];
    const content = {
      title: clip(run.title, MAX_TITLE),
      preview: clip(preview, MAX_PREVIEW),
      status_label: { text: this.deps.locale() === 'zh_cn' ? label.zh : label.en, type: label.type },
      link: { link: this.deps.linkTo(run.chatId) },
      notify: { close_notify: !felt },
    };
    const update_fields = [TITLE, PREVIEW, STATUS_LABEL, SHOWN_TIME, SORT_TIME, ...(felt ? [NOTIFY] : [])];
    try {
      for (const user_id of run.people()) {
        if (!user_id) continue;
        const biz_id = `steps-${createHash('sha256').update(`${run.chatId}\n${user_id}`).digest('hex').slice(0, 32)}`;
        const app_feed_card = { biz_id, ...content };
        const { data } = await this.send('PUT', '/batch', { feed_cards: [{ user_id, app_feed_card, update_fields }] });
        // Only a person's first step in a conversation finds no card to change.
        if (data?.failed_cards?.length) await this.send('POST', '', { app_feed_card, user_ids: [user_id] });
      }
    } catch (error) {
      // Without the permission, or where Feishu has no such cards, the work is still followed in the chat.
      this.pausedUntil = Date.now() + PAUSE_MS;
      log.warn('step-nudges', 'paused', { error });
    }
  }

  private async send(method: string, path: string, data: object): Promise<{ data?: { failed_cards?: unknown[] } }> {
    return this.deps.request({ method, url: `/open-apis/im/v2/app_feed_card${path}`, params: { user_id_type: 'open_id' }, data });
  }
}

interface Change {
  preview: string;
  state: State;
  /** Whether the phone should give its light notification. */
  felt: boolean;
}

/** The steps of one run. */
export class RunNudges {
  private readonly startedAt = Date.now();
  private lastAt = 0;
  private next: string | undefined;
  private timer: NodeJS.Timeout | undefined;
  private shown: Change | undefined;
  private work: Promise<void> = Promise.resolve();

  constructor(
    private readonly waiting: () => boolean,
    private readonly wanted: () => boolean,
    private readonly locale: () => CardLocale,
    private readonly show: (change: Change) => Promise<void>,
  ) {}

  handle(event: AgentEvent): void {
    // The first sign of a call has no arguments yet, which are what tells the step.
    if (event.type === 'tool_use' && event.input !== undefined) this.step(toolGlance(event.name, event.input, this.locale()));
  }

  /** Something the agent does now. */
  step(what: string): void {
    this.next = oneLine(what, MAX_PREVIEW);
    if (this.timer !== undefined) return;
    const now = Date.now();
    const at = Math.max(now + SETTLE_MS, this.startedAt + FIRST_NUDGE_MS, this.lastAt + NUDGE_GAP_MS);
    this.timer = setTimeout(() => this.flush(), at - now);
    this.timer.unref();
  }

  /** The answer in the chat notifies by itself. */
  async finish(state: Exclude<State, 'working' | 'waiting'>): Promise<void> {
    clearTimeout(this.timer);
    if (this.shown) this.change({ ...this.shown, state, felt: false });
    await this.work;
  }

  private flush(): void {
    this.timer = undefined;
    if (this.next === undefined) return;
    this.lastAt = Date.now();
    // The card that asks a person notifies by itself.
    const waiting = this.waiting();
    this.change({ preview: this.next, state: waiting ? 'waiting' : 'working', felt: !waiting });
    this.next = undefined;
  }

  private change(change: Change): void {
    if (!this.wanted()) return;
    this.shown = change;
    this.work = this.work.then(() => this.show(change));
  }
}
