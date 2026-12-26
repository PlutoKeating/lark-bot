import { describe, expect, it, vi } from 'vitest';
import type { ModelListing } from '../../src/adapters/types.js';
import { ModelCatalog } from '../../src/agents/models.js';

const LISTING: ModelListing = {
  providers: [
    { id: 'one', displayName: 'One', models: [{ id: 'shared' }, { id: 'vendor/deep' }] },
    { id: 'two', displayName: 'Two', models: [{ id: 'shared' }] },
    { id: 'silent', displayName: 'Silent', models: [] },
  ],
  default: { provider: 'two', model: 'shared' },
};

describe('ModelCatalog', () => {
  it('finds a model by its route or its name, and prefers the provider of the default', async () => {
    const catalog = new ModelCatalog(async () => LISTING);
    expect(await catalog.find('one/shared')).toEqual({ provider: 'one', model: 'shared' });
    expect(await catalog.find('shared')).toEqual({ provider: 'two', model: 'shared' });
    expect(await catalog.find('vendor/deep')).toEqual({ provider: 'one', model: 'vendor/deep' });
    expect(await catalog.find('silent/any')).toBeUndefined();
    expect(await catalog.default()).toEqual(LISTING.default);
    expect(catalog.providerName('one')).toBe('One');
  });

  it('keeps a chosen model whose provider lists nothing, but not one of an unknown provider', async () => {
    const catalog = new ModelCatalog(async () => LISTING);
    expect(await catalog.route('silent/any/model')).toEqual({ provider: 'silent', model: 'any/model' });
    expect(await catalog.route('gone/model')).toBeUndefined();
    expect(await catalog.route('unknown')).toBeUndefined();
  });

  it('trusts a chosen route when the agent cannot say what it has', async () => {
    const catalog = new ModelCatalog(async () => { throw new Error('broken'); });
    expect(await catalog.route('one/shared')).toEqual({ provider: 'one', model: 'shared' });
    await expect(catalog.route('shared')).rejects.toThrow('broken');
    await expect(catalog.listing()).rejects.toThrow('broken');
  });

  it('asks again after a minute, once for everybody, and never makes a task wait for it', async () => {
    let now = 0;
    const ask = vi.fn(async (): Promise<ModelListing> => LISTING);
    const catalog = new ModelCatalog(ask, () => now);
    await Promise.all([catalog.listing(), catalog.default(), catalog.find('shared')]);
    expect(ask).toHaveBeenCalledTimes(1);
    now = 61_000;
    ask.mockReturnValueOnce(new Promise(() => undefined));
    expect(await catalog.route('one/shared')).toEqual({ provider: 'one', model: 'shared' });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('uses the new default of the agent as soon as somebody changed it there', async () => {
    let now = 0;
    const ask = vi.fn(async (): Promise<ModelListing> => LISTING);
    const catalog = new ModelCatalog(ask, () => now);
    await catalog.default();
    now = 61_000;
    ask.mockResolvedValueOnce({ ...LISTING, default: { provider: 'one', model: 'shared' } });
    expect(await catalog.default()).toEqual({ provider: 'one', model: 'shared' });
  });

  it('shows the last list when a new one fails', async () => {
    let now = 0;
    const ask = vi.fn(async (): Promise<ModelListing> => LISTING);
    const catalog = new ModelCatalog(ask, () => now);
    await catalog.listing();
    now = 61_000;
    ask.mockRejectedValueOnce(new Error('offline'));
    expect(await catalog.listing()).toBe(LISTING);
  });
});
