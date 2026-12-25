import { describe, expect, it } from 'vitest';
import { ModelDirectory } from '../../src/agents/models.js';

const directory = new ModelDirectory({
  listProviders: async () => [
    { id: 'alpha', name: 'Alpha', models: [{ id: 'fast', name: 'Fast' }, { id: 'org/big', name: 'Big' }] },
    { id: 'beta', name: 'Beta', models: [{ id: 'fast', name: 'Fast (Beta)' }, { id: 'only', name: 'Only' }] },
  ],
  defaultModel: async () => ({ provider: 'beta', model: 'only' }),
});

describe('ModelDirectory', () => {
  it('resolves full routes, also when the model name has a slash of its own', async () => {
    expect(await directory.resolve('alpha/org/big')).toEqual({ provider: 'alpha', model: 'org/big' });
    expect(await directory.resolve('org/big')).toEqual({ provider: 'alpha', model: 'org/big' });
  });

  it('resolves a bare name, preferring the default provider', async () => {
    expect(await directory.resolve(' only ')).toEqual({ provider: 'beta', model: 'only' });
    expect(await directory.resolve('fast')).toEqual({ provider: 'beta', model: 'fast' });
  });

  it('knows nothing about other models', async () => {
    expect(await directory.resolve('missing')).toBeUndefined();
    expect(await directory.resolve('gamma/fast')).toBeUndefined();
  });

  it('gives the names people know, or the ids of what is gone', async () => {
    expect(await directory.names({ provider: 'beta', model: 'fast' })).toEqual({ provider: 'Beta', model: 'Fast (Beta)' });
    expect(await directory.names({ provider: 'gone', model: 'x' })).toEqual({ provider: 'gone', model: 'x' });
  });
});
