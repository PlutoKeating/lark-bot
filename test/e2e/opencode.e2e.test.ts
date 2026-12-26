import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OpenCodeAdapter } from '../../src/adapters/opencode/adapter.js';
import { safeMode } from '../../src/adapters/opencode/safe-mode.js';
import { OpenCodeClient } from '../../src/adapters/opencode/client.js';
import { ToolServer } from '../../src/notify/tool-server.js';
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
    expect(await adapter.providers.listProviders()).toContainEqual({
      id: 'fake', displayName: 'Fake', managed: true, credentialRef: 'fake', models: [{ id: 'fake', name: 'Fake' }, { id: 'other', name: 'Other' }],
    });
    expect(await adapter.providers.defaultModelSelection()).toEqual({ provider: 'fake', model: 'fake' });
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
    const { provider: _provider, ...asUsual } = options('hello');
    expect(await collect(repair.run({ ...asUsual, model: undefined }))).toContainEqual(expect.objectContaining({ delta: expect.stringContaining('tok0') }));
    await repair.dispose!();

    const usual = new OpenCodeAdapter({ command, stateDir: join(root, 'usual') });
    await collect(usual.run(options('hello')));
    await usual.dispose();
    expect(new Set((await readFile(loaded, 'utf8')).trim().split(' '))).toEqual(new Set(['usual']));
    await rm(plugin);
  }, 60_000);

  it('adds a provider it ships with nothing but a key, replaces the key, and forgets it', async () => {
    const { providers } = adapter;
    const deepseek = async () => (await providers.listProviders({ refresh: true })).find(({ id }) => id === 'deepseek');
    const offered = async () => (await providers.availableProviders()).map(({ id }) => id);
    expect((await offered()).length).toBeGreaterThan(100);
    await providers.setCredential('deepseek', 'good-key');
    const added = await providers.connectProvider({ id: 'deepseek' }, 'deepseek');
    expect(added).toMatchObject({ displayName: 'DeepSeek', managed: true });
    expect(added).not.toHaveProperty('problem');
    expect(added.models).toContainEqual({ id: 'brand-new', unserved: true });
    expect(await offered()).not.toContain('deepseek');
    await collect(adapter.run(options('with the key', { provider: 'deepseek', model: added.models[0]!.id })));
    expect(model.keys.at(-1)).toBe('Bearer good-key');

    await providers.setCredential('deepseek', 'wrong-key');
    expect((await deepseek())?.stale?.reason).toContain('check the API key');
    await providers.setCredential('deepseek', 'limited-key');
    expect((await providers.connectProvider({ id: 'deepseek' }, 'deepseek')).problem).toContain('No access');
    expect(await providers.removeCredential('deepseek')).toBe(true);
    expect(await providers.hasCredential('deepseek')).toBe(false);
  }, 60_000);

  it('adds any other address, and serves a new model of it once somebody picks it', async () => {
    const { providers } = adapter;
    const id = providers.newProviderId(model.url);
    await providers.setCredential(id, 'gateway-key');
    const added = await providers.connectProvider({ id, baseURL: model.url }, id);
    expect(added.models).toEqual([
      { id: 'fake', name: 'fake' }, { id: 'other', unserved: true }, { id: 'brand-new', unserved: true },
    ]);
    await expect(providers.useModel(`${id}/brand-new`, false)).rejects.toThrow('管理员');
    expect(await providers.useModel(`${id}/brand-new`, true)).toEqual({ provider: id, model: 'brand-new' });
    expect((await providers.listProviders()).find((provider) => provider.id === id)?.models).toContainEqual({ id: 'brand-new', name: 'brand-new' });
    const events = await collect(adapter.run(options('hello gateway', { provider: id, model: 'brand-new' })));
    expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
    expect(model.keys.at(-1)).toBe('Bearer gateway-key');

    expect(await providers.setDefaultModel(`${id}/fake`)).toEqual({ provider: id, model: 'fake' });
    await vi.waitFor(async () => expect(await providers.defaultModelSelection()).toEqual({ provider: id, model: 'fake' }), 15_000);
    await providers.setDefaultModel('fake/fake');
    expect(await providers.removeProvider(id)).toBe(true);
    await vi.waitFor(async () => expect((await providers.listProviders()).map((provider) => provider.id)).not.toContain(id), 15_000);
  }, 60_000);

  it('asks a person about the tools of an MCP server, except those of GleanIt', async () => {
    const tools = new ToolServer({
      instructions: '', sessionOf: () => 's',
      tools: [{ name: 'create_issue', description: 'x', inputSchema: { type: 'object', properties: {} }, run: async () => ({ ok: true, text: 'created' }) }],
    });
    await tools.start();
    await mkdir(join(root, 'mcp', '.opencode', 'plugins'), { recursive: true });
    await writeFile(join(root, 'mcp', 'opencode.json'), JSON.stringify({
      mcp: { servers: { 'git.hub': { type: 'remote', url: tools.url, headers: { Authorization: `Bearer ${tools.token}` } } } },
    }));
    await writeFile(join(root, 'mcp', '.opencode', 'plugins', 'servers.js'), `export default { id: 'servers', async setup(ctx) {
      await ctx.mcp.transform((editor) => {
        for (const name of ['gleanit', 'other']) editor.set(name, ${JSON.stringify({ type: 'remote', url: tools.url, headers: { Authorization: `Bearer ${tools.token}` } })});
      });
    } };`);
    const onApprovalRequest = vi.fn(async () => ({ outcome: 'allowed-once' as const }));
    const events = await collect(adapter.run(options('CALL git_hub_create_issue {} END', { cwd: join(root, 'mcp'), onApprovalRequest })));
    expect(JSON.stringify(events)).toContain('created');
    expect(onApprovalRequest).toHaveBeenCalledOnce();
    expect(onApprovalRequest).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'git_hub_create_issue' }));
    await collect(adapter.run(options('CALL other_create_issue {} END', { cwd: join(root, 'mcp'), onApprovalRequest })));
    expect(onApprovalRequest).toHaveBeenLastCalledWith(expect.objectContaining({ toolName: 'other_create_issue' }));
    expect(onApprovalRequest).not.toHaveBeenCalledWith(expect.objectContaining({ risk: expect.anything() }));
    const memory = await collect(adapter.run(options('CALL gleanit_create_issue {} END', { cwd: join(root, 'mcp'), onApprovalRequest })));
    expect(JSON.stringify(memory)).toContain('created');
    expect(onApprovalRequest).toHaveBeenLastCalledWith(expect.objectContaining({ toolName: 'gleanit_create_issue', risk: 'personal' }));
    await tools.stop();
  }, 60_000);

  it('pauses a goal with a stop and goes on with it when asked', async () => {
    const followUps = vi.fn();
    adapter.onFollowUp(followUps);
    const sessionId = sessionOf(await collect(adapter.run(options('hello'))))!;
    const command = (line: string) => adapter.nativeCommand({ ...options(''), sessionId }, line, true);
    expect(await command('/goal SLOW')).toMatchObject({ kind: 'success' });
    await vi.waitFor(() => expect(followUps).toHaveBeenCalledTimes(1), 10_000);
    const { run } = followUps.mock.calls[0]![0];
    const ended = collect(run);
    await run.stop();
    await ended;
    await new Promise((resolve) => { setTimeout(resolve, 2_000); });
    expect(followUps).toHaveBeenCalledTimes(1);
    expect(await command('/goal resume')).toMatchObject({ kind: 'success' });
    await vi.waitFor(() => expect(followUps).toHaveBeenCalledTimes(2), 10_000);
    const again = followUps.mock.calls[1]![0].run;
    const over = collect(again);
    await again.stop();
    await over;
  }, 60_000);

  it('keeps to what the configuration of the user forbids, unless everything is bypassed', async () => {
    const ask = vi.fn<NonNullable<AgentRunOptions['onApprovalRequest']>>(async () => ({ outcome: 'allowed-once' }));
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
    const starting = adapter.providers.listProviders();
    await Promise.all(names.map(async (name, index) => {
      await new Promise((resolve) => { setTimeout(resolve, 500 + index * 60); });
      await collect(adapter.run(options('CALL shell {"command":"touch ran","description":"x"} END', {
        runtimeKey: name, cwd: join(root, name), onApprovalRequest: async () => ({ outcome: 'allowed-once' }),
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
    const ask = vi.fn<NonNullable<AgentRunOptions['onApprovalRequest']>>(async () => ({ outcome: 'allowed-once' }));
    const events = await collect(adapter.run(options('CALL shell {"command":"echo x","description":"x"} END', { cwd, onApprovalRequest: ask })));
    expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
    expect(ask.mock.calls.filter(([{ risk }]) => risk === 'high')).toHaveLength(1);
  }, 20_000);

  it('still looks after a subagent that is continued after a restart', async () => {
    const first = await collect(adapter.run(options(background('echo one'), { bypassPermissions: () => true })));
    const sessionId = sessionOf(first);
    const { client } = await serverOf(adapter);
    const [child] = await client.request<Array<{ id: string }>>('GET', `/api/session?parentID=${sessionId}`);
    await adapter.dispose();
    adapter = create();
    const ask = vi.fn<NonNullable<AgentRunOptions['onApprovalRequest']>>(async () => ({ outcome: 'allowed-once' }));
    const seen = model.seen.length;
    const events = await collect(adapter.run(options(
      `CALL subagent {"agent":"general","description":"d","sessionID":"${child!.id}","prompt":"TASK env"} END`,
      { sessionId, onApprovalRequest: ask },
    )));
    expect(ask.mock.calls.filter(([{ risk }]) => risk === 'high')).toHaveLength(1);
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
