import type { AgentEvent, AgentRun, SteerInput, SteerReceipt } from '../types.js';
import { EventChannel } from './event-channel.js';

interface PendingSteer {
  text: string;
  settle(outcome: 'inserted' | 'dropped'): void;
}

/**
 * One contiguous busy interval of a session, shown to people as one run. It keeps the promises every
 * run makes: exactly one last event, nothing after it, and a clear fate for every message that came in between.
 */
export abstract class RunActivity {
  readonly events = new EventChannel<AgentEvent>();
  readonly settled: Promise<void>;
  stopRequested = false;
  /** Resolves once the prompt reached the agent; steering and stopping wait for it. */
  started: Promise<unknown> = Promise.resolve();
  /** Messages the model has read. */
  protected readonly delivered = new Set<string>();
  protected ended = false;
  private readonly steers = new Map<string, PendingSteer>();
  private resolveSettled!: () => void;

  constructor(private readonly where: { sessionId: string; cwd: string | undefined; model: string | undefined }) {
    this.settled = new Promise((resolve) => { this.resolveSettled = resolve; });
    this.events.push({ type: 'system', ...where });
  }

  /** Take back a message that waits for the model, or find out that it was read meanwhile. */
  protected abstract withdraw(messageId: string): Promise<'inserted' | 'dropped'>;

  get active(): boolean {
    return !this.ended;
  }

  /** Follow a message the agent accepted under this id until the model reads it. */
  addSteer(messageId: string, text: string): SteerReceipt {
    let settle!: PendingSteer['settle'];
    const settled = new Promise<'inserted' | 'dropped'>((resolve) => { settle = resolve; });
    if (this.delivered.has(messageId)) {
      this.events.push({ type: 'steered', text });
      settle('inserted');
    } else if (this.ended) {
      void this.withdraw(messageId).then(settle);
    } else {
      this.steers.set(messageId, { text, settle });
    }
    return { settled };
  }

  /** The model has read this message. */
  deliver(messageId: string): void {
    this.delivered.add(messageId);
    const steer = this.steers.get(messageId);
    if (steer === undefined) return;
    this.steers.delete(messageId);
    this.events.push({ type: 'steered', text: steer.text });
    steer.settle('inserted');
  }

  complete(terminationReason: 'normal' | 'interrupted'): void {
    this.end({ type: 'done', sessionId: this.where.sessionId, terminationReason });
  }

  /** An error after a stop is how some agents end the turn, so the stop explains it. */
  fail(message: string, resumeRejected = false): void {
    if (this.stopRequested) return this.complete('interrupted');
    this.end({ type: 'error', message, terminationReason: 'failed', ...(resumeRejected ? { resumeRejected: true } : {}) });
  }

  settledWithin(timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      void this.settled.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  handle(runId: string, control: { steer(input: SteerInput): Promise<SteerReceipt | undefined>; stop(): Promise<void> }): AgentRun {
    return { runId, events: this.events, ...control, waitForExit: (timeoutMs) => this.settledWithin(timeoutMs) };
  }

  protected get pendingSteers(): readonly string[] {
    return [...this.steers.keys()];
  }

  protected end(event: AgentEvent): void {
    if (this.ended) return;
    this.ended = true;
    this.events.push(event);
    this.events.close();
    for (const [messageId, steer] of this.steers) void this.withdraw(messageId).then(steer.settle);
    this.steers.clear();
    this.resolveSettled();
  }
}
