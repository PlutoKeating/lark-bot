import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeOpenCode, CATALOG } from '../../fixtures/opencode-providers.js';

describe('the providers of OpenCode', () => {
  let server: Server;
  let url: string;
  /** What the address offers; a number is the status it fails with. */
  let offer: string[] | number;
  let asked: number;
  let opencode: FakeOpenCode;

  beforeEach(async () => {
    offer = ['new', 'known'];
    asked = 0;
    server = createServer((request, response) => {
      asked += 1;
      const status = typeof offer === 'number' ? offer : 200;
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: Array.isArray(offer) ? offer.map((id) => ({ id })) : [] }));
      request.resume();
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    opencode = new FakeOpenCode({
      ...CATALOG,
      gateway: { name: 'Gateway', models: ['known', 'retired'], baseURL: url },
      cloud: { name: 'Cloud', models: ['c'], form: [{ key: 'accountId', title: 'Account ID' }] },
    }, { keys: ['gateway'] });
  });
  afterEach(async () => {
    opencode.dispose();
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  });
  const gateway = async (options?: { refresh: boolean }) => (await opencode.providers.listProviders(options)).find(({ id }) => id === 'gateway')!;

  it('offers what the provider lists now, new models included, and asks it again only after a while', async () => {
    const models = (await gateway({ refresh: true })).models;
    expect(models).toContainEqual({ id: 'new', unserved: true });
    expect(models.map(({ id }) => id)).toContain('known');
    const before = asked;
    await gateway();
    expect(asked).toBe(before);
    opencode.now += 24 * 60 * 60_000;
    await gateway({ refresh: true });
    expect(asked).toBeGreaterThan(before);
  });

  it('keeps the last list when a key stops working, and says why and since when', async () => {
    await gateway({ refresh: true });
    const since = opencode.now;
    opencode.now += 60_000;
    offer = 401;
    const { models, stale } = await gateway({ refresh: true });
    expect(models.map(({ id }) => id)).toContain('new');
    expect(stale).toEqual({ reason: expect.stringContaining('check the API key'), since });
    offer = ['new'];
    expect(await gateway({ refresh: true })).not.toHaveProperty('stale');
  });

  it('makes a new model usable when an administrator picks it, with what is known about images', async () => {
    offer = ['new-vision'];
    await gateway({ refresh: true });
    await expect(opencode.providers.useModel('gateway/new-vision', false)).rejects.toThrow('管理员');
    expect(opencode.config.providers().size).toBe(0);
    expect(await opencode.providers.useModel('gateway/new-vision', true)).toEqual({ provider: 'gateway', model: 'new-vision' });
    expect(opencode.config.providers().get('gateway')?.models).toMatchObject({ 'new-vision': { capabilities: { input: ['text', 'image'] } } });
  });

  it('offers what can be added with a key, the makers of models first, and asks for what else a provider needs', async () => {
    const available = await opencode.providers.availableProviders();
    expect(available.map(({ id }) => id)).toEqual(['openai', 'cloud', 'deepseek']);
    expect(available[1]?.fields).toEqual([{ key: 'accountId', title: 'Account ID', placeholder: '' }]);
    await opencode.providers.setCredential('cloud', 'k1');
    await opencode.providers.connectProvider({ id: 'cloud', fields: { accountId: 'acc' } }, 'cloud');
    await opencode.providers.setCredential('cloud', 'k2');
    // The account stays when only the key is replaced, and no older key is left behind.
    expect(opencode.credentials.filter(({ integrationID }) => integrationID === 'cloud').map(({ value }) => value))
      .toEqual([{ type: 'key', key: 'k2', metadata: { accountId: 'acc' } }]);
  });

  it('still lists a provider without a key when its address was changed by hand', async () => {
    await opencode.config.updateProvider('openai', { baseURL: url });
    expect((await opencode.providers.availableProviders()).map(({ id }) => id)).toContain('openai');
  });

  it('forgets key and configuration of a removed provider', async () => {
    await opencode.providers.useModel('gateway/new', true).catch(() => undefined);
    await gateway({ refresh: true });
    expect(await opencode.providers.removeProvider('gateway')).toBe(true);
    expect(opencode.credentials).toEqual([]);
    expect(await opencode.providers.removeProvider('gateway')).toBe(false);
  });
});
