import { describe, expect, it, vi } from 'vitest';
import { handleJellit, handleMemory, isJellitInvitation } from '../../src/commands/companions.js';
import type { CommandContext } from '../../src/commands/index.js';
import type { HandedTask } from '../../src/jellit/link.js';
import { newKeys } from '../../src/jellit/seal.js';

const code = `jellit-hailit-1.${Buffer.from(JSON.stringify({
  relay: 'https://relay.example', channel: 'channel_0123456789', key: newKeys().publicKey, secret: Buffer.alloc(32).toString('base64url'), name: 'J',
})).toString('base64url')}`;

function context(overrides: Partial<CommandContext> = {}) {
  const channel = { sendMarkdown: vi.fn(async () => undefined), sendCard: vi.fn(async () => 'om'), updateCard: vi.fn(async () => undefined) };
  const jellit = {
    paired: undefined as { person: string; chatId: string; scope: string; name: string; host: string } | undefined,
    pair: vi.fn(async (_invitation: object, chat: { person: string; chatId: string; scope: string }) => { jellit.paired = { ...chat, name: 'J', host: 'relay.example' }; }),
    unpair: vi.fn(async () => undefined),
    decide: vi.fn(async (): Promise<HandedTask | undefined> => ({ id: 't', title: 'T', what: 'w', expiresAt: 0, state: 'working', seq: 1 })),
  };
  const ctx = {
    scope: 'oc', chatId: 'oc', messageId: 'om_card', chatMode: 'p2p', senderId: 'ou_me', channel, jellit,
    accessManager: { isAdmin: (id: string) => id === 'ou_me' }, agent: { name: 'Codex' }, ...overrides,
  } as unknown as CommandContext;
  return { ctx, jellit, channel, said: () => JSON.stringify([channel.sendMarkdown.mock.calls, channel.sendCard.mock.calls, channel.updateCard.mock.calls]) };
}

describe('/jellit', () => {
  it('pairs with the text from JellIt, in a private chat of an admin only', async () => {
    const { ctx, jellit, said } = context();
    expect(isJellitInvitation(` ${code}\n`)).toBe(true);
    await handleJellit(code, ctx);
    expect(jellit.pair).toHaveBeenCalledWith(expect.objectContaining({ channel: 'channel_0123456789' }), { person: 'ou_me', chatId: 'oc', scope: 'oc' }, 'Codex');
    expect(said()).toContain('已经接上 JellIt');
    for (const refused of [{ chatMode: 'group' as const }, { senderId: 'ou_other' }]) {
      const other = context(refused);
      await handleJellit(code, other.ctx);
      expect(other.jellit.pair).not.toHaveBeenCalled();
    }
  });

  it('passes on what the person decided and settles the card', async () => {
    const { ctx, jellit, channel, said } = context();
    await handleJellit('do t', ctx);
    expect(jellit.decide).toHaveBeenCalledWith('t', true, 'ou_me');
    expect(channel.updateCard).toHaveBeenCalledWith('om_card', expect.anything());
    jellit.decide.mockResolvedValueOnce(undefined);
    await handleJellit('skip t', ctx);
    expect(said()).toContain('已经处理过了');
  });
});

describe('/memory', () => {
  it('leads to GleanIt without needing it', async () => {
    const { ctx, said } = context();
    await handleMemory('', ctx, async () => undefined);
    expect(said()).toContain('看看 GleanIt');
    await handleMemory('connect', ctx, async () => undefined);
    expect(said()).not.toContain('接上了');
  });

  it('connects the agents through GleanIt itself', async () => {
    const { ctx, said } = context();
    await handleMemory('connect', ctx, async () => 'true');
    expect(said()).toContain('接上了');
    const failed = context();
    await handleMemory('connect', failed.ctx, async () => 'false');
    expect(failed.said()).toContain('没有接上');
  });
});
