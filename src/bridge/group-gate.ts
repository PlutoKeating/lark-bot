import type { AccessManager } from '../config/access-manager.js';
import type { GroupChoice, GroupConsent, HeldMessage, WaitingGroup } from '../bot/group-consent.js';
import { bilingualMarkdown } from '../card/i18n.js';
import { groupConsentText, renderGroupConsentCard } from '../card/group-consent-card.js';
import { settleCard } from '../card/settled-card.js';
import type { CommandChannel } from '../commands/index.js';
import { log } from '../core/logger.js';
import type { SendOptions } from './send-options.js';

/** Somebody who writes on while the owner has not answered must not fill the memory. */
const MAX_HELD = 20;
/** What somebody wanted yesterday may no longer be what they want. */
const HELD_MS = 24 * 60 * 60_000;

export interface GroupGateDeps<T extends HeldMessage> {
  access: Pick<AccessManager, 'snapshot' | 'isAdmin'>;
  consent: GroupConsent | undefined;
  channel: Pick<CommandChannel, 'sendCard' | 'sendMarkdown' | 'updateCard'>;
  describe: (chatId: string) => Promise<{ name?: string | undefined; members?: number | undefined }>;
  /** Goes on with a message that waited for the owner. */
  release: (message: T) => Promise<void>;
  /** The owner allowed a group in which nobody has written yet. */
  greet: (chatId: string, person: string) => void;
  onDecided: () => void;
}

const placeOf = (message: HeldMessage | undefined): SendOptions =>
  message ? { replyTo: message.messageId, ...(message.threadId ? { threadId: message.threadId } : {}) } : {};

/** Holds back what a group asks for until the owner of the computer said, once, that it may direct it. */
export class GroupGate<T extends HeldMessage> {
  /** Groups whose question is on its way. */
  private readonly asking = new Set<string>();

  constructor(private readonly deps: GroupGateDeps<T>) {}

  private get waiting(): Record<string, WaitingGroup<T>> {
    return (this.deps.consent?.waiting ?? {}) as Record<string, WaitingGroup<T>>;
  }

  private get owner(): string | undefined {
    return this.deps.access.snapshot().admins[0];
  }

  standing(chatId: string): 'yes' | 'no' | 'ask' {
    const { allowedChats, admins } = this.deps.access.snapshot();
    const { consent } = this.deps;
    if (allowedChats.length > 0) return allowedChats.includes(chatId) || consent?.allowed.includes(chatId) ? 'yes' : 'no';
    // Without an administrator there is nobody to ask, and private chats are open to everybody as well. A group that
    // waits for one goes on waiting for the next.
    if (consent === undefined || (admins.length === 0 && this.waiting[chatId] === undefined)) return 'yes';
    return consent.of(chatId) ?? 'ask';
  }

  async ask(chatId: string, person: string, message?: T): Promise<void> {
    const entry = this.waiting[chatId] ??= { chatId, held: [], told: [], full: [] };
    const fits = entry.held.length < MAX_HELD;
    if (message && fits) entry.held.push(withoutRaw(message));
    await this.deps.consent!.save();
    if (entry.owner === undefined) await this.question(entry, person);
    else if (message && fits) await this.show(entry);
    // The owner sees the question right there.
    if (message && !this.deps.access.isAdmin(person)) await this.tell(entry, message, fits);
  }

  /** After a start or a change of who may do what: asks a new owner, and settles what is no question any more. */
  async resume(): Promise<void> {
    for (const entry of Object.values(this.waiting)) {
      const standing = this.standing(entry.chatId);
      if (standing !== 'ask') {
        await this.settle(entry, standing === 'yes');
        continue;
      }
      if (this.owner === undefined || entry.owner === this.owner) continue;
      const earlier = entry.cardId;
      delete entry.cardId;
      await this.question(entry);
      void settleCard(this.deps.channel, earlier, { zh: '电脑换了主人，已经改问新的主人。', en: 'The computer has a new owner, who is being asked instead.' });
    }
  }

  /** False for somebody who may not decide. */
  async decide(chatId: string, choice: GroupChoice, person: string, cardId: string): Promise<boolean> {
    const { access, consent, channel } = this.deps;
    if (!consent || !access.isAdmin(person)) return false;
    await consent.decide(chatId, choice);
    this.deps.onDecided();
    void settleCard(channel, cardId, groupConsentText(this.waiting[chatId] ?? { chatId }, choice));
    for (const entry of Object.values(this.waiting)) {
      if (entry.chatId !== chatId && choice !== 'all') continue;
      const standing = this.standing(entry.chatId);
      if (standing === 'ask') continue;
      if (entry.cardId !== cardId) void settleCard(channel, entry.cardId, groupConsentText(entry, choice));
      await this.settle(entry, standing === 'yes', person);
    }
    return true;
  }

  private async question(entry: WaitingGroup<T>, person?: string): Promise<void> {
    const { chatId } = entry;
    const { owner } = this;
    if (owner === undefined || this.asking.has(chatId)) return;
    this.asking.add(chatId);
    try {
      Object.assign(entry, await this.deps.describe(chatId).catch((error: unknown) => { log.warn('group-gate', 'unknown-group', { error }); }));
      const shown = entry.held.length;
      const card = renderGroupConsentCard(entry);
      const here = (): Promise<string | undefined> => this.deps.channel.sendCard(chatId, card, placeOf(entry.held.at(-1)));
      const cardId = person !== undefined && this.deps.access.isAdmin(person)
        ? await here()
        // A person who never wrote to the bot may be out of its reach, but can press the button in the group.
        : await this.deps.channel.sendCard(owner, card).catch((error: unknown) => { log.warn('group-gate', 'owner-unreachable', { error }); return here(); });
      Object.assign(entry, { owner, cardId });
      await this.deps.consent!.save();
      if (entry.held.length !== shown) await this.show(entry);
    } finally {
      this.asking.delete(chatId);
    }
  }

  /** Brings the card up to date with what waits. */
  private async show(entry: WaitingGroup<T>): Promise<void> {
    if (entry.cardId === undefined || this.waiting[entry.chatId] !== entry) return;
    await this.deps.channel.updateCard(entry.cardId, renderGroupConsentCard(entry))
      .catch((error: unknown) => { log.warn('group-gate', 'card-not-updated', { error }); });
  }

  /** Everybody hears once that their messages wait, and once that no more fit. */
  private async tell(entry: WaitingGroup<T>, message: T, fits: boolean): Promise<void> {
    const people = fits ? entry.told : entry.full;
    if (people.includes(message.senderId)) return;
    people.push(message.senderId);
    await this.deps.consent!.save();
    await this.deps.channel.sendMarkdown(message.chatId, fits
      ? bilingualMarkdown(
          '这个群第一次用，要先由电脑的主人放行。已经在问了，点头后就接着做。',
          'This group is new here, so the owner of the computer has to allow it first. The question is out; work starts once they agree.',
        )
      : bilingualMarkdown(
          `已经有 ${MAX_HELD} 条在等主人放行，这一条和后面的都没有留下。放行后请再说一次。`,
          `${MAX_HELD} messages already wait for the owner, so this one and those after it were not kept. Say it again once the group is allowed.`,
        ), placeOf(message));
  }

  private async settle(entry: WaitingGroup<T>, allowed: boolean, person = this.owner): Promise<void> {
    const { chatId, held } = entry;
    delete this.waiting[chatId];
    await this.deps.consent!.save();
    if (allowed) void this.goOn(chatId, held, person);
    else if (held.length > 0) this.say(chatId, held.at(-1), '主人没有放行这个群。', 'The owner did not allow this group.');
  }

  private async goOn(chatId: string, held: readonly T[], person: string | undefined): Promise<void> {
    if (held.length === 0) {
      if (person !== undefined) this.deps.greet(chatId, person);
      return;
    }
    const expired = held.filter(({ createTime }) => Date.now() - createTime > HELD_MS);
    for (const senderId of new Set(expired.map((message) => message.senderId))) {
      const theirs = expired.filter((message) => message.senderId === senderId);
      this.say(
        chatId, theirs.at(-1),
        `群放行了。你有 ${theirs.length} 条等了超过一天，没有执行；还要做的话请再说一次。`,
        `The group is allowed now. ${theirs.length} of your messages waited for more than a day and were not carried out. Say it again if you still want it.`,
      );
    }
    for (const message of held) {
      if (expired.includes(message)) continue;
      await this.deps.release(message).catch((error: unknown) => log.fail('group-gate', error, { chatId, messageId: message.messageId }));
    }
  }

  private say(chatId: string, to: T | undefined, zh: string, en: string): void {
    void this.deps.channel.sendMarkdown(chatId, bilingualMarkdown(zh, en), placeOf(to))
      .catch((error: unknown) => log.fail('group-gate', error, { chatId }));
  }
}

/** The event as Feishu sent it is not needed again and would fill the file. */
function withoutRaw<T extends HeldMessage>(message: T): T {
  const { raw: _raw, ...rest } = message as T & { raw?: unknown };
  return rest as unknown as T;
}
