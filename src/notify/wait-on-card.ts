import type { SendOptions } from '../bridge/send-options.js';
import { settleCard, type CardUpdater, type LocalizedText } from '../card/settled-card.js';

export interface CardPlace {
  chatId: string;
  threadId?: string | undefined;
  messageId?: string | undefined;
}

export interface WaitingCard<T> {
  channel: CardUpdater & { sendCard(chatId: string, card: object, options?: SendOptions): Promise<string | undefined> };
  place: CardPlace;
  card: object;
  /** Settles when somebody decides, and also after `withdraw`. */
  decision: Promise<T>;
  /** Takes the open request back; nobody can answer it afterwards. */
  withdraw: () => void;
  /** Fires when the agent that asked is no longer there to hear the answer. */
  signal?: AbortSignal | undefined;
  onShown?: (messageId: string | undefined) => void;
  outcome: (decision: T) => LocalizedText;
}

/** Shows a card and waits for what a person makes of it. Throws when Feishu does not take the card. */
export async function waitOnCard<T>({ channel, place, card, decision, withdraw, signal, onShown, outcome }: WaitingCard<T>): Promise<T> {
  if (signal?.aborted) {
    withdraw();
    return decision;
  }
  signal?.addEventListener('abort', withdraw);
  try {
    const { chatId, threadId, messageId: anchor } = place;
    const shown = await channel.sendCard(chatId, card, threadId && anchor ? { threadId, replyTo: anchor } : undefined);
    onShown?.(shown);
    const decided = await decision;
    await settleCard(channel, shown, outcome(decided));
    return decided;
  } catch (error) {
    withdraw();
    throw error;
  } finally {
    signal?.removeEventListener('abort', withdraw);
  }
}
