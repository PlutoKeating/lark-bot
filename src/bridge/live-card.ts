import { setTimeout as pause } from 'node:timers/promises';
import { log } from '../core/logger.js';
import type { LiveCard } from './types.js';

/** Feishu takes at most 5 changes of one message per second. */
const PACE_MS = 300;
const RETRY_AFTER_MS = [500, 1_000];

/**
 * Keeps a card message at the newest version asked for. One worker shows the
 * versions; whatever is asked for while it is busy replaces what still waits.
 * `show` resolves to false when the message is gone for good.
 */
export function liveCard(messageId: string, show: (card: object) => Promise<boolean>): LiveCard {
  let wanted: object | undefined;
  let worker: Promise<void> | undefined;
  let gone = false;
  let hurry = new AbortController();

  const deliver = async (card: object): Promise<void> => {
    for (const wait of [...RETRY_AFTER_MS, undefined]) {
      try {
        gone = !await show(card);
        return;
      } catch (error) {
        // The messages carry the result, so the run goes on without the card.
        log.warn('lark-card', 'not-shown', { messageId, error, again: wait !== undefined });
        if (wait !== undefined) await pause(wait);
      }
    }
  };
  const work = async (): Promise<void> => {
    while (wanted !== undefined && !gone) {
      await pause(PACE_MS, undefined, { ref: false, signal: hurry.signal }).catch(() => undefined);
      const card = wanted;
      wanted = undefined;
      await deliver(card);
    }
    worker = undefined;
    hurry = new AbortController();
  };

  return {
    update(card) {
      wanted = card;
      worker ??= work();
    },
    async settle(card) {
      wanted = card;
      hurry.abort();
      await (worker ??= work());
    },
  };
}
