import { describe, expect, it, vi } from 'vitest';
import { SecretRequestRegistry } from '../../src/secret/registry.js';

const SENTINEL = 'SECRET_SENTINEL_MUST_NOT_ESCAPE';

describe('SecretRequestRegistry', () => {
  it('stores the value once and never repeats it', async () => {
    const set = vi.fn().mockResolvedValue(undefined);
    const registry = new SecretRequestRegistry({ configured: () => true, set });
    const { id } = registry.register('chat-a', 'admin-a');
    const receipt = await registry.submit('chat-a', id, 'admin-a', ` ${SENTINEL}\n`);
    expect(set).toHaveBeenCalledWith(SENTINEL);
    expect(receipt).toEqual({ ok: true });
    expect(await registry.submit('chat-a', id, 'admin-a', SENTINEL)).toMatchObject({ ok: false });
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('says nothing of the value when storing it fails', async () => {
    const registry = new SecretRequestRegistry({ configured: () => true, set: async (value) => { throw new Error(`cannot store ${value}`); } });
    const { id } = registry.register('s', 'a');
    expect(await registry.submit('s', id, 'a', SENTINEL)).toEqual({ ok: false, error: 'write-failed' });
  });

  it('refuses another chat, another person, an empty value and a form that is too old', async () => {
    let now = 0;
    const set = vi.fn();
    const registry = new SecretRequestRegistry({ configured: () => true, set }, () => now);
    const { id } = registry.register('s', 'a');
    expect(await registry.submit('other', id, 'a', SENTINEL)).toMatchObject({ error: 'invalid-request' });
    expect(await registry.submit('s', id, 'other', SENTINEL)).toMatchObject({ error: 'forbidden' });
    expect(registry.cancel('s', id, undefined)).toMatchObject({ error: 'forbidden' });
    expect(await registry.submit('s', id, 'a', ' ')).toMatchObject({ error: 'empty-value' });
    now = 11 * 60_000;
    expect(await registry.submit('s', id, 'a', SENTINEL)).toMatchObject({ error: 'expired' });
    expect(set).not.toHaveBeenCalled();
  });
});
