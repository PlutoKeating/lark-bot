import { describe, expect, it, vi } from 'vitest';
import { ChannelUpdate } from '../../src/upgrade/channel-update.js';

describe('ChannelUpdate', () => {
  const running = vi.fn().mockResolvedValue(undefined);
  const installed = async () => true;
  const offerOf = async (update: ChannelUpdate): Promise<string> => {
    const check = await update.check({ scope: 'chat-a', actorId: 'ou_admin' });
    if (check.kind !== 'available') throw new Error(check.kind);
    return check.offerId;
  };

  it('reports the update in progress instead of offering or cancelling anything', async () => {
    const update = { targetVersion: '0.19.0', startedAt: '2026-12-25T01:19:00.000Z' };
    const start = vi.fn();
    const probe = vi.fn().mockResolvedValue('0.19.0');
    const active = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(update);
    const controller = new ChannelUpdate({
      current: '0.18.0', probe, handoff: { start, running: active }, installed,
    });
    const offerId = await offerOf(controller);

    await expect(controller.check({ scope: 'chat-a', actorId: 'ou_admin' })).resolves.toEqual({ kind: 'running', ...update });
    for (const decision of ['confirm', 'cancel'] as const) {
      await expect(controller.decide({
        offerId, scope: 'chat-a', actorId: 'ou_admin', decision,
        route: { chatId: 'oc_chat' },
      })).resolves.toEqual({ kind: 'busy', ...update });
    }
    expect(probe).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
  });

  it('binds an available-version offer to its scope and administrator before handing it to the worker', async () => {
    const start = vi.fn().mockResolvedValue({ accepted: true, id: 'update-1' });
    const controller = new ChannelUpdate({
      current: '0.18.0', probe: vi.fn().mockResolvedValue('0.19.0'),
      handoff: { start, running }, installed, now: () => 1_000,
    });
    const offerId = await offerOf(controller);
    await expect(controller.decide({
      offerId, scope: 'chat-a', actorId: 'ou_other', decision: 'confirm',
      route: { chatId: 'oc_chat' },
    })).resolves.toEqual({ kind: 'stale' });
    await expect(controller.decide({
      offerId, scope: 'chat-a', actorId: 'ou_admin', decision: 'confirm',
      route: { chatId: 'oc_chat', threadId: 'omt_thread' },
    })).resolves.toEqual({ kind: 'started', targetVersion: '0.19.0' });
    expect(start).toHaveBeenCalledWith('0.19.0', {
      chatId: 'oc_chat', threadId: 'omt_thread',
    });
  });

  it('cancels an offer without starting any update and consumes the card once', async () => {
    const start = vi.fn();
    const controller = new ChannelUpdate({
      current: '0.18.0', probe: vi.fn().mockResolvedValue('0.19.0'),
      handoff: { start, running }, installed,
    });
    const offerId = await offerOf(controller);
    const input = {
      offerId, scope: 'chat-a', actorId: 'ou_admin', decision: 'cancel' as const,
      route: { chatId: 'oc_chat' },
    };

    await expect(controller.decide(input)).resolves.toEqual({ kind: 'cancelled' });
    await expect(controller.decide(input)).resolves.toEqual({ kind: 'stale' });
    expect(start).not.toHaveBeenCalled();
  });

  it('fails closed when the update worker cannot be launched', async () => {
    const controller = new ChannelUpdate({
      current: '0.18.0', probe: vi.fn().mockResolvedValue('0.19.0'),
      handoff: { start: vi.fn().mockRejectedValue(new Error('spawn failed')), running },
      installed,
    });
    const offerId = await offerOf(controller);

    await expect(controller.decide({
      offerId, scope: 'chat-a', actorId: 'ou_admin', decision: 'confirm',
      route: { chatId: 'oc_chat' },
    })).resolves.toEqual({ kind: 'failed' });
  });

  it('leaves a bot without a background service to its owner', async () => {
    const update = new ChannelUpdate({
      current: '0.18.0', probe: async () => '0.19.0', handoff: { start: vi.fn(), running }, installed: async () => false,
    });
    await expect(update.check({ scope: 'chat-a', actorId: 'ou_admin' }))
      .resolves.toEqual({ kind: 'unmanaged', current: '0.18.0', latest: '0.19.0' });
  });

  it('forgets an offer after ten minutes', async () => {
    let now = 0;
    const start = vi.fn();
    const update = new ChannelUpdate({
      current: '0.18.0', probe: async () => '0.19.0', handoff: { start, running }, installed, now: () => now,
    });
    const offerId = await offerOf(update);
    now = 10 * 60_000 + 1;
    await expect(update.decide({
      offerId, scope: 'chat-a', actorId: 'ou_admin', decision: 'confirm', route: { chatId: 'oc_chat' },
    })).resolves.toEqual({ kind: 'stale' });
    expect(start).not.toHaveBeenCalled();
  });
});
