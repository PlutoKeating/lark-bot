import { describe, expect, it, vi } from 'vitest';
import { adaptLarkChannel } from '../../src/bridge/lark-channel.js';
import type { LarkChannel } from '@larksuite/channel';

describe('the Feishu channel', () => {
  it('uploads an in-memory file without granting local filesystem access', async () => {
    const send = vi.fn().mockResolvedValue({ messageId: 'file-message' });
    const channel = { send } as unknown as LarkChannel;
    const bridge = adaptLarkChannel(channel);
    const content = Buffer.from('diagnostic');

    await bridge.sendFile?.('chat-a', 'diagnostic.md', content, {
      replyTo: 'msg-a',
      threadId: 'thread-a',
    });

    expect(send).toHaveBeenCalledWith(
      'chat-a',
      { file: { source: content, fileName: 'diagnostic.md' } },
      { replyTo: 'msg-a', replyInThread: true },
    );
  });

  it('uses a stable Feishu uuid for crash-safe idempotent card creation', async () => {
    const create = vi.fn().mockResolvedValue({ data: { message_id: 'card-message' } });
    const reply = vi.fn().mockResolvedValue({ data: { message_id: 'thread-card-message' } });
    const send = vi.fn();
    const channel = {
      send,
      rawClient: { im: { v1: { message: { create, reply } } } },
    } as unknown as LarkChannel;
    const bridge = adaptLarkChannel(channel);
    const card = { schema: '2.0', body: { elements: [] } };

    await bridge.sendCard?.('oc_chat', card, { idempotencyKey: 'projection:s1:seq:7' });
    await bridge.sendCard?.('oc_chat', card, { idempotencyKey: 'projection:s1:seq:7' });
    await bridge.sendCard?.('oc_chat', card, {
      idempotencyKey: 'projection:s1:seq:8', threadId: 'om_thread_root',
    });

    expect(send).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0]?.[0]).toEqual(create.mock.calls[1]?.[0]);
    expect(create).toHaveBeenCalledWith({
      params: { receive_id_type: 'chat_id' },
      data: expect.objectContaining({
        receive_id: 'oc_chat', msg_type: 'interactive', content: JSON.stringify(card),
        uuid: expect.stringMatching(/^[a-f0-9]{50}$/u),
      }),
    });
    expect(reply).toHaveBeenCalledWith({
      path: { message_id: 'om_thread_root' },
      data: expect.objectContaining({
        msg_type: 'interactive', reply_in_thread: true,
        uuid: expect.stringMatching(/^[a-f0-9]{50}$/u),
      }),
    });

    create.mockResolvedValueOnce({ code: 999, msg: 'denied' });
    await expect(bridge.sendCard?.('oc_chat', card, { idempotencyKey: 'projection:error' }))
      .rejects.toThrow('denied');
    create.mockResolvedValueOnce({ code: 0, data: {} });
    await expect(bridge.sendCard?.('oc_chat', card, { idempotencyKey: 'projection:no-id' }))
      .rejects.toThrow('no message_id');
  });

  describe('a live card', () => {
    async function open(updateCard: ReturnType<typeof vi.fn>) {
      const send = vi.fn(async () => ({ messageId: 'om_live' }));
      const card = await adaptLarkChannel({ send, updateCard } as unknown as LarkChannel).openCard('oc_chat', { v: 0 });
      return { card, send, shown: () => updateCard.mock.calls.map(([, { v }]) => v as number) };
    }

    it('skips the versions nobody would have had time to see', async () => {
      const { card, send, shown } = await open(vi.fn(async () => undefined));
      for (const v of [1, 2, 3]) card.update({ v });
      await vi.waitFor(() => expect(shown()).toEqual([3]));
      card.update({ v: 4 });
      await card.settle({ v: 5 });
      expect(shown()).toEqual([3, 5]);
      expect(send).toHaveBeenCalledOnce();
    });

    it('tries again when Feishu does not answer, and gives up quietly', async () => {
      const { card, shown } = await open(vi.fn(async () => { throw new Error('timeout'); }));
      await card.settle({ v: 1 });
      expect(shown()).toEqual([1, 1, 1]);
    });

    it('shows nothing more once somebody withdrew the message', async () => {
      const { card, shown } = await open(vi.fn(async () => { throw Object.assign(new Error('gone'), { code: 230011 }); }));
      for (const v of [1, 2]) await card.settle({ v });
      expect(shown()).toEqual([1]);
    });
  });
});
