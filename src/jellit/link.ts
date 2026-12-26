import { readFile, rm } from 'node:fs/promises';
import { hostname } from 'node:os';
import type { AgentEvent } from '../adapters/types.js';
import type { ActiveRunHandle } from '../bot/active-runs.js';
import { redactSecrets } from '../config/security.js';
import { log } from '../core/logger.js';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { ownPackageInfo } from '../platform/own-package.js';
import { newKeys, relayToken, Seal, type Envelope, type Invitation } from './seal.js';
import { Relay, RelayError } from './relay.js';

export type TaskState = 'waiting' | 'declined' | 'working' | 'done' | 'failed' | 'stopped';

interface News { at: string; step?: string; result?: string }

export interface HandedTask {
  id: string;
  title: string;
  what: string;
  expiresAt: number;
  state: TaskState;
  seq: number;
  /** The latest news of it, kept because the letter that brought it stays with the relay for one day only. */
  last?: News;
  /** The card that asks about it; the work answers there. */
  messageId?: string;
}

/** The private chat in which somebody paired. Only that person decides here. */
export interface PairedChat {
  person: string;
  chatId: string;
  scope: string;
}

interface Pairing extends PairedChat, Invitation {
  privateKey: string;
  tasks: HandedTask[];
  /** What JellIt has not taken yet, in order. */
  unsent: Envelope[];
}

export interface JellitDeps {
  file: string;
  /** Asks the person; resolves to the message that did. */
  ask: (task: HandedTask, chat: PairedChat) => Promise<string | undefined>;
  /** Shows on the card what became of it. */
  settle: (task: HandedTask, chat: PairedChat) => Promise<void>;
  /** Hands it to the agent of the chat. */
  begin: (task: HandedTask, chat: PairedChat) => Promise<void>;
  stop: (runId: string, chat: PairedChat) => Promise<void>;
  onUnpaired: (chat: PairedChat) => Promise<void>;
  fetcher?: typeof fetch;
  now?: () => number;
  stepGapMs?: number;
  retryMs?: readonly number[];
}

const OVER: ReadonlySet<TaskState> = new Set(['declined', 'done', 'failed', 'stopped']);
const MAX_WAITING = 5;
const MAX_KEPT = 100;
const MAX_TITLE = 100;
const MAX_WHAT = 4_000;
const MAX_RESULT = 8_000;
const MAX_STEP = 200;
const LONGEST_MS = 24 * 60 * 60_000;
const RETRY_MS = [1_000, 5_000, 30_000, 120_000, 300_000];
/** Refused this often in a row, over some minutes, the pairing is really gone and not just answered wrongly once. */
const REFUSALS = 5;

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() !== '' && value.length <= max ? value.trim() : undefined;
}

const newsOf = ({ id, seq, state, last }: HandedTask): object => ({ type: 'update', task: id, seq, state, ...last });

/** Takes tasks somebody approved in JellIt, asks again on the phone and tells JellIt how they go. */
export class JellitLink {
  private pairing: Pairing | undefined;
  private saving: Promise<void> = Promise.resolve();
  private sending: Promise<void> | undefined;
  private ending = new AbortController();
  private readonly runs = new Map<string, string>();
  private readonly steps = new Map<string, { at: number; next?: string; timer?: NodeJS.Timeout }>();
  private readonly now: () => number;

  constructor(private readonly deps: JellitDeps) {
    this.now = deps.now ?? Date.now;
  }

  get paired(): (PairedChat & { name: string; host: string }) | undefined {
    const pairing = this.pairing;
    return pairing && { person: pairing.person, chatId: pairing.chatId, scope: pairing.scope, name: pairing.name, host: new URL(pairing.relay).host };
  }

  /** `endedWhileAway` says what became of work that was going on when the bot went down. */
  async start(endedWhileAway: (messageId: string) => 'done' | 'failed' | 'stopped' | undefined): Promise<void> {
    try {
      this.pairing = JSON.parse(await readFile(this.deps.file, 'utf8')) as Pairing;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return;
    }
    for (const task of this.pairing.tasks) {
      const end = task.state === 'working' && task.messageId ? endedWhileAway(task.messageId) : undefined;
      if (end) await this.report(task, end);
    }
    void this.listen();
  }

  stop(): void {
    this.ending.abort();
    for (const { timer } of this.steps.values()) clearTimeout(timer);
  }

  async pair(invitation: Invitation, chat: PairedChat, agent: string): Promise<void> {
    const { publicKey, privateKey } = newKeys();
    const next: Pairing = { ...invitation, ...chat, privateKey, tasks: [], unsent: [] };
    const hello = this.sealOf(next).close('to-jellit', {
      type: 'hello', name: hostname().slice(0, 60), agent, app: ownPackageInfo().version, platform: process.platform,
    });
    await this.relayOf(next).join(publicKey, hello);
    if (this.pairing) await this.unpair();
    this.pairing = next;
    await this.save();
    void this.listen();
  }

  async unpair(): Promise<void> {
    const pairing = this.pairing;
    if (!pairing) return;
    await this.relayOf(pairing).leave().catch((error: unknown) => { log.warn('jellit', 'leave-failed', { error }); });
    await this.forget();
  }

  /** What the person answered on the card. Undefined when there is nothing to answer any more. */
  async decide(id: string, accept: boolean, person: string): Promise<HandedTask | undefined> {
    const { pairing } = this;
    const task = pairing?.tasks.find((candidate) => candidate.id === id);
    if (!pairing || task?.state !== 'waiting' || person !== pairing.person) return undefined;
    if (task.expiresAt <= this.now()) return this.finish(task, 'stopped');
    if (!accept) return this.finish(task, 'declined');
    await this.report(task, 'working');
    try {
      await this.deps.begin(task, pairing);
    } catch (error) {
      await this.finish(task, 'failed', redactSecrets(error instanceof Error ? error.message : String(error)));
      throw error;
    }
    return task;
  }

  handed(messageId: string): boolean {
    return this.taskOf(messageId) !== undefined;
  }

  /** Whether the work on this message was called off before it began. */
  calledOff(messageId: string): boolean {
    const task = this.taskOf(messageId);
    return task !== undefined && OVER.has(task.state);
  }

  /** Work that was called off while it was being prepared ends here. */
  async started(messageId: string, run: ActiveRunHandle): Promise<void> {
    if (!this.pairing || !this.taskOf(messageId)) return;
    this.runs.set(messageId, run.runId);
    if (this.calledOff(messageId)) await this.deps.stop(run.runId, this.pairing);
  }

  /** A line about each step, not more often than somebody could read. */
  step(messageId: string, event: AgentEvent, glance: (name: string, input: unknown) => string): void {
    const task = this.taskOf(messageId);
    if (task?.state !== 'working' || event.type !== 'tool_use' || event.input === undefined) return;
    const gap = this.deps.stepGapMs ?? 10_000;
    const known = this.steps.get(task.id) ?? { at: 0 };
    this.steps.set(task.id, known);
    known.next = redactSecrets(glance(event.name, event.input)).slice(0, MAX_STEP);
    if (known.timer) return;
    known.timer = setTimeout(() => {
      delete known.timer;
      known.at = this.now();
      if (task.state === 'working') void this.report(task, 'working', { step: known.next! });
    }, Math.max(0, known.at + gap - this.now()));
    known.timer.unref();
  }

  async ended(messageId: string, state: 'completed' | 'failed' | 'interrupted', said: string | undefined): Promise<void> {
    const task = this.taskOf(messageId);
    this.runs.delete(messageId);
    if (task?.state !== 'working') return;
    await this.report(task, state === 'completed' ? 'done' : state === 'interrupted' ? 'stopped' : 'failed', said ? { result: redactSecrets(said).slice(0, MAX_RESULT) } : {});
  }

  private taskOf(messageId: string): HandedTask | undefined {
    return this.pairing?.tasks.find((task) => task.messageId === messageId);
  }

  private async finish(task: HandedTask, state: TaskState, result?: string): Promise<HandedTask> {
    await this.report(task, state, result === undefined ? {} : { result });
    return task;
  }

  /** Once something is over, nothing that comes later changes it. */
  private async report(task: HandedTask, state: TaskState, more: Omit<News, 'at'> = {}): Promise<void> {
    if (!this.pairing || OVER.has(task.state)) return;
    task.state = state;
    task.seq += 1;
    task.last = { at: new Date(this.now()).toISOString(), ...more };
    if (OVER.has(state)) {
      clearTimeout(this.steps.get(task.id)?.timer);
      this.steps.delete(task.id);
    }
    // A step nobody has fetched yet is replaced by the next one on the other side, by its number.
    await this.tell(this.pairing, newsOf(task));
  }

  /** Says the latest again. It changes nothing and asks nobody. */
  private async repeat(id: unknown, pairing: Pairing): Promise<void> {
    if (!text(id, 64)) return;
    const task = pairing.tasks.find((candidate) => candidate.id === id);
    await this.tell(pairing, task ? newsOf(task) : { type: 'unknown', task: id });
  }

  private async tell(pairing: Pairing, content: object): Promise<void> {
    pairing.unsent.push(this.sealOf(pairing).close('to-jellit', content));
    await this.save();
    this.sending ??= this.deliver().finally(() => { this.sending = undefined; });
  }

  private async deliver(): Promise<void> {
    for (let attempt = 0; this.pairing?.unsent[0] && !this.ending.signal.aborted;) {
      const { pairing } = this;
      const [envelope] = pairing.unsent;
      try {
        await this.relayOf(pairing).send(envelope!);
        pairing.unsent.shift();
        attempt = 0;
        await this.save();
      } catch (error) {
        // Whether the pairing is over is for the listener to find out.
        await this.pause(error, attempt++);
      }
    }
  }

  private async listen(): Promise<void> {
    this.ending.abort();
    this.ending = new AbortController();
    const { signal } = this.ending;
    const { pairing } = this;
    if (!pairing) return;
    if (pairing.unsent.length > 0) this.sending ??= this.deliver().finally(() => { this.sending = undefined; });
    const relay = this.relayOf(pairing);
    const seal = this.sealOf(pairing);
    for (let attempt = 0, refused = 0; !signal.aborted;) {
      try {
        const since = Date.now();
        const letters = await relay.receive(signal);
        for (const envelope of letters) {
          await this.accept(seal.open('to-hailit', envelope), pairing);
          await relay.done(envelope.id);
        }
        attempt = refused = 0;
        // While JellIt has this turned off for everybody, the relay does not wait before it says that there is nothing.
        if (letters.length === 0 && Date.now() - since < 1_000) await this.rest(this.retries[Math.min(2, this.retries.length - 1)]!);
      } catch (error) {
        if (signal.aborted) return;
        refused = error instanceof RelayError && error.over ? refused + 1 : 0;
        if (refused >= REFUSALS) {
          await this.forget();
          await this.deps.onUnpaired(pairing);
          return;
        }
        await this.pause(error, attempt++);
      }
    }
  }

  private async pause(error: unknown, attempt: number): Promise<void> {
    log.warn('jellit', 'relay-unreachable', { error, attempt });
    await this.rest((error instanceof RelayError ? error.retryAfterMs : undefined) ?? this.retries[Math.min(attempt, this.retries.length - 1)]!);
  }

  private get retries(): readonly number[] {
    return this.deps.retryMs ?? RETRY_MS;
  }

  private async rest(wait: number): Promise<void> {
    const { signal } = this.ending;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, wait);
      signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }

  private async accept(content: unknown, pairing: Pairing): Promise<void> {
    if (typeof content !== 'object' || content === null) {
      log.warn('jellit', 'unreadable');
      return;
    }
    const message = content as { type?: unknown; task?: unknown };
    if (message.type === 'task') await this.take(message.task as Record<string, unknown> | undefined, pairing);
    else if (message.type === 'stop') await this.callOff(message.task, pairing);
    else if (message.type === 'report') await this.repeat(message.task, pairing);
  }

  private async take(input: Record<string, unknown> | undefined, pairing: Pairing): Promise<void> {
    const id = text(input?.id, 64);
    const title = text(input?.title, MAX_TITLE);
    const what = text(input?.what, MAX_WHAT);
    const until = Date.parse(String(input?.expires_at));
    if (!id || !title || !what || Number.isNaN(until)) {
      log.warn('jellit', 'malformed-task');
      return;
    }
    // The same mail can arrive twice.
    if (pairing.tasks.some((task) => task.id === id)) return;
    const task: HandedTask = { id, title, what, expiresAt: Math.min(until, this.now() + LONGEST_MS), state: 'waiting', seq: 0 };
    const crowded = pairing.tasks.filter(({ state }) => state === 'waiting').length >= MAX_WAITING;
    const expired = task.expiresAt <= this.now();
    // Remembered once somebody was asked: when Feishu cannot be reached, the mail stays at the relay and comes again.
    const messageId = expired || crowded ? undefined : await this.deps.ask(task, pairing);
    if (messageId !== undefined) task.messageId = messageId;
    pairing.tasks = [...pairing.tasks.filter(({ state }, index, all) => !OVER.has(state) || index >= all.length - MAX_KEPT), task];
    await this.report(task, expired ? 'stopped' : crowded ? 'declined' : messageId === undefined ? 'failed' : 'waiting');
  }

  private async callOff(id: unknown, pairing: Pairing): Promise<void> {
    const task = pairing.tasks.find((candidate) => candidate.id === id);
    if (!task || OVER.has(task.state)) return;
    const runId = task.messageId === undefined ? undefined : this.runs.get(task.messageId);
    await this.report(task, 'stopped');
    if (runId) await this.deps.stop(runId, pairing);
    await this.deps.settle(task, pairing);
  }

  private async forget(): Promise<void> {
    this.pairing = undefined;
    this.ending.abort();
    await this.saving;
    await rm(this.deps.file, { force: true });
  }

  private save(): Promise<void> {
    const { pairing } = this;
    const save = this.saving.then(async () => {
      if (pairing && pairing === this.pairing) await writeFileAtomic(this.deps.file, `${JSON.stringify(pairing, null, 2)}\n`, { mode: 0o600 });
    });
    this.saving = save.catch(() => undefined);
    return save;
  }

  private relayOf(pairing: Pairing): Relay {
    return new Relay(`${pairing.relay}/${pairing.channel}`, relayToken(pairing), this.deps.fetcher);
  }

  private sealOf({ channel, privateKey, key, secret }: Pairing): Seal {
    return new Seal(channel, privateKey, key, secret);
  }
}
