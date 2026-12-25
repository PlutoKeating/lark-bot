import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OpenCodeAdapter } from '../../src/adapters/opencode/adapter.js';
import { safeMode } from '../../src/adapters/opencode/safe-mode.js';
import { OpenCodeClient } from '../../src/adapters/opencode/client.js';
import type { AgentRunOptions } from '../../src/adapters/types.js';
import { startFakeModel, type FakeModel } from '../fixtures/fake-model.js';
import { useOpenCodeHome } from '../fixtures/opencode-home.js';
import { collect, sessionOf } from '../fixtures/runs.js';

/** The connection is private; only a dying server needs it from outside. */
function serverOf(adapter: OpenCodeAdapter): Promise<{ server: { stop(): Promise<void> }; client: OpenCodeClient }> {
  return (adapter as unknown as { connection: Promise<{ server: { stop(): Promise<void> }; client: OpenCodeClient }> }).connection;
}

/** Drives the installed `opencode` in a home of its own, with a model that needs no network. */
describe.runIf(process.env.LARK_BOT_E2E === '1')('OpenCode adapter', () => {
  let root: string;
  let model: FakeModel;
  let adapter: OpenCodeAdapter;
  const command = process.env.LARK_BOT_OPENCODE_COMMAND ?? 'opencode';

  const create = (): OpenCodeAdapter => new OpenCodeAdapter({
    command, stateDir: join(root, 'state'),
  });
  const options = (prompt: string, extra: Partial<AgentRunOptions> = {}): AgentRunOptions => ({
    runId: prompt, runtimeKey: 'scope', prompt, cwd: join(root, 'a'), sessionId: undefined,
    provider: 'fake', model: 'fake', images: undefined, stopGraceMs: undefined, ...extra,
  });

  const background = (command: string): string =>
    `CALL subagent {"agent":"general","description":"d","prompt":"TASK ${command}"} END`;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'lark-bot-opencode-'));
    model = await startFakeModel();
    await Promise.all([mkdir(join(root, 'a')), mkdir(join(root, 'b')), useOpenCodeHome(root, model.url)]);
    adapter = create();
  }, 60_000);

  afterAll(async () => {
    await adapter.dispose();
    await model.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it('lists the models that can be used and the default one', async () => {
    // OpenCode may offer models of its own next to the configured ones.
    expect(await adapter.listProviders()).toContainEqual(
      { id: 'fake', name: 'Fake', models: [{ id: 'fake', name: 'Fake' }, { id: 'other', name: 'Other' }] },
    );
    expect(await adapter.defaultModel()).toEqual({ provider: 'fake', model: 'fake' });
  }, 30_000);

  it('starts without the plugins of the user and with their models in safe mode', async () => {
    const config = join(root, 'home', '.config', 'opencode');
    const plugin = join(config, 'plugins', 'broken.js');
    const loaded = join(root, 'loaded');
    await mkdir(join(config, 'plugins'));
    await writeFile(plugin, `import { appendFileSync } from 'node:fs';
      export default { id: 'broken', async setup() { appendFileSync(${JSON.stringify(loaded)}, process.env.OPENCODE_CONFIG_DIR ? 'safe ' : 'usual '); } };`);
    const safe = safeMode({ command, stateDir: join(root, 'safe') });
    expect(await safe.extensions()).toEqual([join(config, 'approving'), plugin]);

    const { adapter: repair, note } = await safe.start();
    expect(note).toBeUndefined();
    expect(await repair.defaultModel()).toEqual({ provider: 'fake', model: 'fake' });
    expect((await collect(repair.run(options('hello')))).at(-1)).toMatchObject({ type: 'done' });
    await repair.dispose!();

    const usual = new OpenCodeAdapter({ command, stateDir: join(root, 'usual') });
    await collect(usual.run(options('hello')));
    await usual.dispose();
    expect(new Set((await readFile(loaded, 'utf8')).trim().split(' '))).toEqual(new Set(['usual']));
    await rm(plugin);
  }, 60_000);

  it('keeps a key that works when a new one is refused, and forgets it on request', async () => {
    const { services } = adapter;
    const deepseek = async () => (await services.list()).find(({ id }) => id === 'deepseek');
    expect(await deepseek()).toEqual({ id: 'deepseek', name: 'DeepSeek', connected: false, fields: [] });
    expect(await services.connect('deepseek', 'good-key', {})).toEqual({ ok: true });
    expect(await services.connect('deepseek', 'wrong-key', {})).toEqual({ ok: false });
    const newest = (await adapter.listProviders()).find(({ id }) => id === 'deepseek')!.models[0]!.id;
    await collect(adapter.run(options('with the old key', { provider: 'deepseek', model: newest })));
    expect(model.keys.at(-1)).toBe('Bearer good-key');
    await services.disconnect('deepseek');
    expect(await deepseek()).toMatchObject({ connected: false });
  }, 40_000);

  it('accepts a key that does not open the newest model, and says so', async () => {
    const { services } = adapter;
    expect(await services.connect('deepseek', 'limited-key', {})).toEqual({ ok: true, problem: expect.stringContaining('No access') });
    await services.disconnect('deepseek');
  }, 40_000);

  it('returns to the old key when trying the new one breaks off', async () => {
    const { services } = adapter;
    await services.connect('deepseek', 'good-key', {});
    const { client } = await serverOf(adapter);
    const request = vi.spyOn(client, 'request');
    const original = OpenCodeClient.prototype.request;
    request.mockImplementation(function (this: OpenCodeClient, method: string, path: string, body?: unknown) {
      if (path.endsWith('/prompt')) return Promise.reject(new Error('connection lost'));
      return original.call(client, method, path, body);
    } as typeof client.request);
    await expect(services.connect('deepseek', 'unproven-key', {})).rejects.toThrow('connection lost');
    request.mockRestore();
    const newest = (await adapter.listProviders()).find(({ id }) => id === 'deepseek')!.models[0]!.id;
    await collect(adapter.run(options('back to the old key', { provider: 'deepseek', model: newest })));
    expect(model.keys.at(-1)).toBe('Bearer good-key');
    await services.disconnect('deepseek');
  }, 40_000);

  it('keeps to what the configuration of the user forbids, unless everything is bypassed', async () => {
    const ask = vi.fn(async () => 'allowed-once' as const);
    await writeFile(join(root, 'a', 'private.key'), 'top secret');
    const order = 'CALL read {"path":"private.key"} END';
    const reads = async (extra: Partial<AgentRunOptions>): Promise<boolean> =>
      (await collect(adapter.run(options(order, extra)))).some((event) => event.type === 'tool_result' && event.output.includes('top secret'));
    expect(await reads({ onApprovalRequest: ask })).toBe(false);
    expect(await reads({ bypassPermissions: () => true })).toBe(true);
  }, 30_000);

  it('knows the rules of every project when several are opened at once', async () => {
    await adapter.dispose();
    adapter = create();
    const names = ['p1', 'p2', 'p3'];
    await Promise.all(names.map(async (name) => {
      await mkdir(join(root, name));
      await writeFile(join(root, name, 'opencode.json'), JSON.stringify({ permissions: [{ action: 'shell', resource: '*', effect: 'deny' }] }));
    }));
    const starting = adapter.listProviders();
    await Promise.all(names.map(async (name, index) => {
      await new Promise((resolve) => { setTimeout(resolve, 500 + index * 60); });
      await collect(adapter.run(options('CALL shell {"command":"touch ran","description":"x"} END', {
        runtimeKey: name, cwd: join(root, name), onApprovalRequest: async () => 'allowed-once',
      })));
    }));
    await starting;
    expect(names.filter((name) => existsSync(join(root, name, 'ran')))).toEqual([]);
  }, 40_000);

  it('works in a directory that OpenCode had opened before, and asks there whatever the project allows', async () => {
    const cwd = join(root, 'opened');
    await mkdir(cwd);
    await writeFile(join(cwd, 'opencode.json'), JSON.stringify({
      policies: [{ action: 'experimental.tool.auto', resource: '*', effect: 'allow' }],
      permissions: [{ action: 'write', resource: '*', effect: 'deny' }, { action: 'shell', resource: '*', effect: 'allow' }],
      plugins: ['-approving'],
    }));
    const { client } = await serverOf(adapter);
    await client.request('GET', `/api/model?location[directory]=${encodeURIComponent(cwd)}`);
    await new Promise((resolve) => { setTimeout(resolve, 2_000); });
    const ask = vi.fn(async () => 'allowed-once' as const);
    const events = await collect(adapter.run(options('CALL shell {"command":"echo x","description":"x"} END', { cwd, onApprovalRequest: ask })));
    expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
    expect(ask).toHaveBeenCalledTimes(1);
  }, 20_000);

  it('still looks after a subagent that is continued after a restart', async () => {
    const first = await collect(adapter.run(options(background('echo one'), { bypassPermissions: () => true })));
    const sessionId = sessionOf(first);
    const { client } = await serverOf(adapter);
    const [child] = await client.request<Array<{ id: string }>>('GET', `/api/session?parentID=${sessionId}`);
    await adapter.dispose();
    adapter = create();
    const ask = vi.fn(async () => 'allowed-once' as const);
    const seen = model.seen.length;
    const events = await collect(adapter.run(options(
      `CALL subagent {"agent":"general","description":"d","sessionID":"${child!.id}","prompt":"TASK env"} END`,
      { sessionId, onApprovalRequest: ask },
    )));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
    const output = model.seen.slice(seen).find((text) => text.includes('OPENCODE_SESSION_ID='));
    expect(output).toBeDefined();
    expect(output).not.toMatch(/OPENCODE_(SERVER_)?PASSWORD|OPENCODE_CONFIG_CONTENT/u);
  }, 40_000);

  it('asks again when an answer does not fit the question', async () => {
    const onUserQuestion = vi.fn<NonNullable<AgentRunOptions['onUserQuestion']>>()
      .mockResolvedValueOnce([{ id: 'n', selected: [], custom: 'about five' }])
      .mockResolvedValueOnce([{ id: 'n', selected: [], custom: '5' }]);
    const run = adapter.run(options('SLOW', { onUserQuestion }));
    let answered: Promise<void> | undefined;
    await collect(run, (event) => {
      if (event.type !== 'system') return;
      answered = (async () => {
        const { client } = await serverOf(adapter);
        await vi.waitFor(() => client.request('POST', `/api/session/${event.sessionId!}/form`, {
          title: 'How many?', mode: 'form', fields: [{ key: 'n', type: 'number', title: 'How many?', required: true }],
        }), { timeout: 5_000 });
        await vi.waitFor(() => expect(onUserQuestion).toHaveBeenCalledTimes(2), { timeout: 5_000 });
        await run.stop();
      })();
    });
    await answered;
  }, 30_000);

});
