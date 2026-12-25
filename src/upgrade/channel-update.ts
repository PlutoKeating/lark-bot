import { randomUUID } from 'node:crypto';
import type { GuardianUpdateHandoff, GuardianUpdateRoute } from '../guardian/update-handoff.js';
import { log } from '../core/logger.js';
import { isNewer, latestVersion } from './update-check.js';

const OFFER_TTL_MS = 10 * 60_000;

export type ChannelUpdateCheck =
  | { kind: 'current'; current: string; latest: string }
  | { kind: 'unavailable'; current: string }
  | { kind: 'unmanaged'; current: string; latest: string }
  | { kind: 'running'; targetVersion: string; startedAt: string }
  | { kind: 'available'; current: string; latest: string; offerId: string };

export type ChannelUpdateDecision =
  | { kind: 'cancelled' }
  | { kind: 'stale' }
  | { kind: 'busy'; targetVersion: string; startedAt: string }
  | { kind: 'failed' }
  | { kind: 'started'; targetVersion: string };

export interface ChannelUpdateOptions {
  /** The version this process runs; the files on disk may already be newer. */
  current: string;
  handoff: Pick<GuardianUpdateHandoff, 'start' | 'running'>;
  /** Whether a background service runs the bot, and so the installed copy. */
  installed(): Promise<boolean>;
  probe?: () => Promise<string | undefined>;
  now?: () => number;
}

interface Offer {
  scope: string;
  actorId: string;
  targetVersion: string;
  expiresAt: number;
}

/** Owner-bound confirmation offers over the durable guardian handoff. */
export class ChannelUpdate {
  private readonly offers = new Map<string, Offer>();
  private readonly now: () => number;

  constructor(private readonly options: ChannelUpdateOptions) {
    this.now = options.now ?? Date.now;
  }

  async check(input: { scope: string; actorId: string }): Promise<ChannelUpdateCheck> {
    const { current } = this.options;
    const running = await this.options.handoff.running();
    if (running) return { kind: 'running', targetVersion: running.targetVersion, startedAt: running.startedAt };
    const latest = await (this.options.probe ?? (() => latestVersion({ cacheMs: 0 })))();
    if (latest === undefined) return { kind: 'unavailable', current };
    if (!isNewer(latest, current)) return { kind: 'current', current, latest };
    if (!await this.options.installed()) return { kind: 'unmanaged', current, latest };
    const offerId = randomUUID();
    this.offers.set(offerId, { ...input, targetVersion: latest, expiresAt: this.now() + OFFER_TTL_MS });
    return { kind: 'available', current, latest, offerId };
  }

  async decide(input: {
    offerId: string;
    scope: string;
    actorId: string;
    decision: 'confirm' | 'cancel';
    route: GuardianUpdateRoute;
  }): Promise<ChannelUpdateDecision> {
    const running = await this.options.handoff.running();
    if (running) return { kind: 'busy', targetVersion: running.targetVersion, startedAt: running.startedAt };
    const offer = this.offers.get(input.offerId);
    if (offer?.scope !== input.scope || offer.actorId !== input.actorId || offer.expiresAt < this.now()) return { kind: 'stale' };
    this.offers.delete(input.offerId);
    if (input.decision === 'cancel') return { kind: 'cancelled' };
    try {
      const started = await this.options.handoff.start(offer.targetVersion, input.route);
      return started.accepted
        ? { kind: 'started', targetVersion: offer.targetVersion }
        : { kind: 'busy', targetVersion: started.targetVersion, startedAt: started.startedAt };
    } catch (error) {
      log.fail('upgrade', error, { step: 'handoff' });
      return { kind: 'failed' };
    }
  }
}
