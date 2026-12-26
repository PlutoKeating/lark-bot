import { afterEach, describe, expect, it, vi } from 'vitest';
import { startDesktop, type Desktop, type DesktopDeps } from '../../src/desktop/server.js';

let desktop: Desktop | undefined;
afterEach(() => { desktop?.close(); });

function deps(overrides: Partial<DesktopDeps> = {}): DesktopDeps {
  const nothing = async () => undefined;
  return {
    version: '0.4.0', bots: async () => [{ name: '小帮手', profile: 'default', running: true }], agents: async () => [],
    early: async () => false, setEarly: vi.fn(nothing), newer: async () => false, update: vi.fn(nothing), setup: vi.fn(nothing),
    control: vi.fn(nothing), exported: async () => Buffer.from('all'), imported: vi.fn(nothing), leave: vi.fn(nothing), ...overrides,
  };
}

async function enter(options: Partial<DesktopDeps> = {}) {
  const made = deps(options);
  desktop = await startDesktop(made);
  const url = new URL(desktop.url);
  const enterWith = (token: string) => fetch(`${url.origin}/api/enter`, { method: 'POST', headers: { 'x-hailit': token } });
  const { session } = await (await enterWith(url.hash.slice(1))).json() as { session: string };
  const call = (method: string, path: string, body?: string) => fetch(`${url.origin}/api/${path}`, { method, headers: { 'x-hailit': session }, ...(body && { body }) });
  return { deps: made, url, call, enterWith, state: async () => await (await call('GET', 'state')).json() as Record<string, unknown> };
}

describe('desktop page', () => {
  it('lets one browser in and nobody without the invitation', async () => {
    const { url, enterWith, state } = await enter();
    expect((await enterWith(url.hash.slice(1))).status).toBe(403);
    expect((await fetch(`${url.origin}/api/state`)).status).toBe(403);
    expect((await fetch(`${url.origin.replace('127.0.0.1', 'localhost')}/`).catch(() => ({ status: 403 }))).status).toBe(403);
    expect(await (await fetch(url.origin)).text()).not.toContain(url.hash.slice(1));
    expect(await state()).toMatchObject({ version: '0.4.0', bots: [{ name: '小帮手' }], experience: { zh: expect.stringContaining('app=0.4.0') } });
  });

  it('shows the code to scan while the bot is being set up, then what went wrong', async () => {
    let finish = (_error: Error): void => {};
    const { call, state } = await enter({
      setup: (show) => new Promise((_, reject) => { show.step('scan'); show.code('data:image/png;base64,x', 'https://example.com'); finish = reject; }),
    });
    await call('POST', 'setup');
    expect(await state()).toMatchObject({ doing: { what: 'setup', step: 'scan', code: { url: 'https://example.com' } } });
    expect((await call('POST', 'setup')).status).toBe(409);
    finish(new Error('二维码过期了'));
    await vi.waitFor(async () => expect(await state()).toMatchObject({ failure: '二维码过期了' }));
  });

  it('controls only bots that exist, exports and imports', async () => {
    const { call, deps: made } = await enter();
    expect((await call('POST', 'restart', '{"profile":"../x"}')).status).toBe(404);
    await call('POST', 'restart', '{"profile":"default"}');
    await vi.waitFor(() => expect(made.control).toHaveBeenCalledWith('default', 'restart'));
    expect(await (await call('GET', 'export')).text()).toBe('all');
    await vi.waitFor(async () => { await call('POST', 'import?replace', 'file'); expect(made.imported).toHaveBeenCalledWith(Buffer.from('file'), true); });
  });

  it('ends after the page was closed', async () => {
    desktop = await startDesktop(deps(), { idleMs: 30 });
    await desktop.closed;
  });
});
