import type { AccessManager } from '../config/access-manager.js';
import type { GroupChoice, GroupConsent } from '../bot/group-consent.js';
import { bilingualMarkdown } from '../card/i18n.js';
import { groupConsentText, renderGroupConsentCard, type AskedGroup } from '../card/group-consent-card.js';
import { settleCard } from '../card/settled-card.js';
import type { CommandChannel } from '../commands/index.js';
import { log } from '../core/logger.js';
import type { SendOptions } from './send-options.js';

/** Somebody who writes on while the owner has not answered must not fill the memory. */
const MAX_HELD = 20;

export interface HeldMessage {
  chatId: string;
  messageId: string;
  threadId?: string;
  senderId: string;
}

export interface GroupGateDeps<T extends HeldMessage> {
  access: Pick<AccessManager, 'snapshot' | 'isAdmin'>;
  consent: GroupConsent | undefined;
  channel: Pick<CommandChannel, 'sendCard' | 'sendMarkdown' | 'updateCard'>;
  describe: (chatId: string) => Promise<Omit<AskedGroup, 'chatId'>>;
  /** Goes on with a message that waited for the owner. */
  release: (message: T) => Promise<void>;
  /** The owner allowed a group in which nobody has written yet. */
  greet: (chatId: string, person: string) => void;
  onDecided: () => void;
}

/** Holds back what a group asks for until the owner of the computer said, once, that it may direct it. */
export class GroupGate<T extends HeldMessage> {
  /** Groups the owner is being asked about, with what waits there. */
  private readonly waiting = new Map<string, { group: AskedGroup; held: T[] }>();

  constructor(private readonly deps: GroupGateDeps<T>) {}

  standing(chatId: string): 'yes' | 'no' | 'ask' {
    const { allowedChats, admins } = this.deps.access.snapshot();
    const known = this.deps.consent?.of(chatId);
    if (allowedChats.length > 0) return allowedChats.includes(chatId) || this.deps.consent?.allowed.includes(chatId) ? 'yes' : 'no';
    // Without an administrator there is nobody to ask, and private chats are open to everybody as well.
    return this.deps.consent === undefined || admins.length === 0 ? 'yes' : known ?? 'ask';
  }

  async ask(chatId: string, person: string, message?: T): Promise<void> {
    const asked = this.waiting.get(chatId);
    if (asked) {
      if (message && asked.held.length < MAX_HELD) asked.held.push(message);
      return;
    }
    const entry = { group: { chatId } as AskedGroup, held: message ? [message] : [] };
    this.waiting.set(chatId, entry);
    Object.assign(entry.group, await this.deps.describe(chatId).catch((error: unknown) => { log.warn('group-gate', 'unknown-group', { error }); }));
    const card = renderGroupConsentCard(entry.group);
    const place: SendOptions = message ? { replyTo: message.messageId, ...(message.threadId ? { threadId: message.threadId } : {}) } : {};
    try {
      if (this.deps.access.isAdmin(person)) {
        await this.deps.channel.sendCard(chatId, card, place);
        return;
      }
      try {
        await this.deps.channel.sendCard(this.deps.access.snapshot().admins[0]!, card);
      } catch (error) {
        // A person who never wrote to the bot may be out of its reach, but can press the button in the group.
        log.warn('group-gate', 'owner-unreachable', { error });
        await this.deps.channel.sendCard(chatId, card, place);
      }
      if (message) {
        await this.deps.channel.sendMarkdown(chatId, bilingualMarkdown(
          '这个群第一次用，要先由电脑的主人放行。已经在问了，点头后就接着做。',
          'This group is new here, so the owner of the computer has to allow it first. The question is out; work starts once they agree.',
        ), place);
      }
    } catch (error) {
      this.waiting.delete(chatId);
      throw error;
    }
  }

  /** False for somebody who may not decide. */
  async decide(chatId: string, choice: GroupChoice, person: string, cardId: string): Promise<boolean> {
    const { access, consent, channel } = this.deps;
    if (!consent || !access.isAdmin(person)) return false;
    await consent.decide(chatId, choice);
    this.deps.onDecided();
    void settleCard(channel, cardId, groupConsentText(this.waiting.get(chatId)?.group ?? { chatId }, choice));
    const settled = choice === 'all' ? [...this.waiting.keys()] : [chatId];
    for (const id of settled) {
      const held = this.waiting.get(id)?.held ?? [];
      this.waiting.delete(id);
      if (this.standing(id) === 'yes') void this.goOn(id, held, person);
      else if (held.length > 0) {
        void channel.sendMarkdown(id, bilingualMarkdown('主人没有放行这个群。', 'The owner did not allow this group.'))
          .catch((error: unknown) => log.fail('group-gate', error, { chatId: id }));
      }
    }
    return true;
  }

  private async goOn(chatId: string, held: readonly T[], person: string): Promise<void> {
    if (held.length === 0) return this.deps.greet(chatId, person);
    for (const message of held) {
      await this.deps.release(message).catch((error: unknown) => log.fail('group-gate', error, { chatId, messageId: message.messageId }));
    }
  }
}
