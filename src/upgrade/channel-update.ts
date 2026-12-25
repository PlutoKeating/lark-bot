import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { log } from '../core/logger.js';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { InstallError, type InstallErrorCode } from './app-install.js';
import { isNewer, latestVersion } from './update-check.js';

const OFFER_TTL_MS = 10 * 60_000;

/** Where to say how the update went. */
export interface UpdateRoute {
  chatId: string;
  /** Anchors the report in its topic. */
  messageId?: string;
  threadId?: string;
}

export interface UpdateResult {
  route: UpdateRoute;
  targetVersion: string;
  /** Undefined when the new version runs. */
  failure?: InstallErrorCode | 'interrupted';
}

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
  | { kind: 'started'; targetVersion: string };

export interface ChannelUpdateOptions {
  /** The version this process runs; the files on disk may already be newer. */
  current: string;
  /** Remembers across the restart who has to hear about it. */
  file: string;
  /** Whether a background service runs the bot, and so the installed copy. */
  installed(): Promise<boolean>;
  install(version: string): Promise<void>;
  /** Restart the service; only a failure lets this process see the end of it. */
  restart(): Promise<void>;
  report(result: UpdateResult): Promise<void>;
  probe?: () => Promise<string | undefined>;
  now?: () => number;
}

interface Offer {
  scope: string;
  actorId: string;
  targetVersion: string;
  expiresAt: number;
}

interface PendingUpdate {
  route: UpdateRoute;
  targetVersion: string;
  startedAt: string;
}

/** Updates the bot from chat: offer, install while it keeps working, restart, and report from the new process. */
export class ChannelUpdate {
  private readonly offers = new Map<string, Offer>();
  private readonly now: () => number;
  private running: PendingUpdate | undefined;

  constructor(private readonly options: ChannelUpdateOptions) {
    this.now = options.now ?? Date.now;
  }

  async check(input: { scope: string; actorId: string }): Promise<ChannelUpdateCheck> {
    const { current } = this.options;
    if (this.running) return { kind: 'running', targetVersion: this.running.targetVersion, startedAt: this.running.startedAt };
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
    route: UpdateRoute;
  }): Promise<ChannelUpdateDecision> {
    if (this.running) return { kind: 'busy', targetVersion: this.running.targetVersion, startedAt: this.running.startedAt };
    const offer = this.offers.get(input.offerId);
    if (offer?.scope !== input.scope || offer.actorId !== input.actorId || offer.expiresAt < this.now()) return { kind: 'stale' };
    this.offers.delete(input.offerId);
    if (input.decision === 'cancel') return { kind: 'cancelled' };
    const update: PendingUpdate = {
      route: input.route,
      targetVersion: offer.targetVersion,
      startedAt: new Date(this.now()).toISOString(),
    };
    this.running = update;
    void this.apply(update).catch((error: unknown) => log.fail('upgrade', error, { step: 'report-failure' }));
    return { kind: 'started', targetVersion: offer.targetVersion };
  }

  private async apply(update: PendingUpdate): Promise<void> {
    const { file, install, restart, report } = this.options;
    try {
      await mkdir(dirname(file), { recursive: true });
      await writeFileAtomic(file, `${JSON.stringify(update)}\n`, { mode: 0o600 });
      await install(update.targetVersion);
      await restart();
    } catch (error) {
      log.fail('upgrade', error, { targetVersion: update.targetVersion });
      this.running = undefined;
      await rm(file, { force: true });
      await report({
        route: update.route,
        targetVersion: update.targetVersion,
        failure: error instanceof InstallError ? error.code : 'failed',
      });
    }
  }

  /** Called once the new process serves the chat. */
  async deliver(): Promise<void> {
    const { file, current, report } = this.options;
    let content: string;
    try {
      content = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    await rm(file, { force: true });
    const { route, targetVersion } = JSON.parse(content) as PendingUpdate;
    await report({ route, targetVersion, ...(targetVersion === current ? {} : { failure: 'interrupted' as const }) });
  }
}
