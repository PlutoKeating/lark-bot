import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OpenCodeAdapter } from '../../src/adapters/opencode/adapter.js';
import { OpenCodeClient } from '../../src/adapters/opencode/client.js';
import type { AgentEvent, AgentRun, AgentRunOptions } from '../../src/adapters/types.js';
import { ToolServer, type ToolCall } from '../../src/notify/tool-server.js';
import { startFakeModel, type FakeModel } from '../fixtures/fake-model.js';
import { useOpenCodeHome } from '../fixtures/opencode-home.js';

/** The connection is private; only a dying server needs it from outside. */
function serverOf(adapter: OpenCodeAdapter): Promise<{ server: { stop(): Promise<void> }; client: OpenCodeClient }> {
  return (adapter as unknown as { connection: Promise<{ server: { stop(): Promise<void> }; client: OpenCodeClient }> }).connection;
}

/** Drives the installed `opencode` in a home of its own, with a model that needs no network. */
describe.runIf(process.env.LARK_BOT_E2E === '1')('OpenCode adapter with the real server', () => {
  let root: string;
  let model: FakeModel;
  let adapter: OpenCodeAdapter;
  let tools: ToolServer;
  /** What the bridge's one tool does in the current test. */
  let onTool: (args: Record<string, unknown>, call: ToolCall) => Promise<string>;
  const command = process.env.LARK_BOT_OPENCODE ?? 'opencode';

  const create = (): OpenCodeAdapter => new OpenCodeAdapter({
    command, stateDir: join(root, 'state'), mcp: () => ({ url: tools.url!, token: tools.token }),
  });
  const options = (prompt: string, extra: Partial<AgentRunOptions> = {}): AgentRunOptions => ({
    runId: prompt, runtimeKey: 'scope', prompt, cwd: join(root, 'a'), sessionId: undefined,
    provider: 'fake', model: 'fake', images: undefined, stopGraceMs: undefined, ...extra,
  });
  const collect = async (run: AgentRun, onEvent?: (event: AgentEvent) => void): Promise<AgentEvent[]> => {
    const events: AgentEvent[] = [];
    for await (const event of run.events) {
      events.push(event);
      onEvent?.(event);
    }
    return events;
  };
  const sessionOf = (events: AgentEvent[]): string => {
    const system = events.find((event) => event.type === 'system');
    return system?.type === 'system' ? system.sessionId! : '';
  };
  const textOf = (events: AgentEvent[]): string =>
    events.flatMap((event) => event.type === 'text' ? [event.delta] : []).join('');

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'lark-bot-opencode-'));
    model = await startFakeModel();
    tools = new ToolServer({
      instructions: 'ZEBRA guidance',
      sessionOf: (meta) => adapter.toolCallSession(meta),
      tools: [{
        name: 'send_file',
        description: 'send a file',
        inputSchema: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } },
        run: async (args, call) => ({ ok: true, text: await onTool(args, call) }),
      }],
    });
    await tools.start();
    await Promise.all([mkdir(join(root, 'a')), mkdir(join(root, 'b')), useOpenCodeHome(root, model.url)]);
    adapter = create();
  }, 60_000);

  afterAll(async () => {
    await adapter.dispose();
    await tools.stop();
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

  it('answers and continues the same session, also after a restart', async () => {
    const first = await collect(adapter.run(options('hi')));
    expect(textOf(first)).toBe('tok0 tok1 tok2 ');
    const sessionId = sessionOf(first);
    expect(first.at(-1)).toEqual({ type: 'done', sessionId, terminationReason: 'normal' });
    await adapter.dispose();
    adapter = create();
    const second = await collect(adapter.run(options('again', { sessionId })));
    expect(sessionOf(second)).toBe(sessionId);
    expect(second.at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
  }, 40_000);

  it('reports a session that no longer exists', async () => {
    const events = await collect(adapter.run(options('hi', { sessionId: adapter.newSessionId() })));
    expect(events.at(-1)).toMatchObject({ type: 'error', resumeRejected: true });
  }, 20_000);

  it('asks before a command and follows the answer', async () => {
    const ask = vi.fn<NonNullable<AgentRunOptions['onApprovalRequest']>>()
      .mockResolvedValueOnce('allowed-once').mockResolvedValueOnce('rejected');
    const order = 'CALL shell {"command":"echo from-shell","description":"say"} END';
    const allowed = await collect(adapter.run(options(order, { onApprovalRequest: ask })));
    expect(ask.mock.calls[0]![0]).toMatchObject({ toolName: 'shell', toolInput: 'echo from-shell' });
    expect(allowed).toContainEqual({ type: 'tool_result', id: expect.any(String), output: expect.stringContaining('from-shell'), isError: false });
    const rejected = await collect(adapter.run(options(order, { onApprovalRequest: ask })));
    expect(rejected.some((event) => event.type === 'tool_result' && event.output.includes('from-shell'))).toBe(false);
    expect(ask).toHaveBeenCalledTimes(2);
  }, 30_000);

  it('does not ask for reading, nor for anything while permissions are bypassed', async () => {
    const ask = vi.fn(async () => 'rejected' as const);
    await writeFile(join(root, 'a', 'note.txt'), 'the note');
    const read = await collect(adapter.run(options('CALL read {"path":"note.txt"} END', { onApprovalRequest: ask })));
    expect(read.some((event) => event.type === 'tool_result' && event.output.includes('the note'))).toBe(true);
    await collect(adapter.run(options('CALL shell {"command":"echo x","description":"x"} END', { onApprovalRequest: ask, bypassPermissions: () => true })));
    expect(ask).not.toHaveBeenCalled();
  }, 30_000);

  it('turns a question into choices and hands the answer back', async () => {
    const onUserQuestion = vi.fn<NonNullable<AgentRunOptions['onUserQuestion']>>(async ({ questions }) =>
      [{ id: questions[0]!.id, selected: ['B'] }]);
    const events = await collect(adapter.run(options(
      'CALL question {"questions":[{"question":"Which one?","header":"Pick","options":[{"label":"A","description":"first"},{"label":"B","description":"second"}]}]} END',
      { onUserQuestion },
    )));
    expect(onUserQuestion.mock.calls[0]![0].questions[0]).toMatchObject({
      question: expect.stringContaining('Which one?'), multiSelect: false,
      options: [{ label: 'A', description: 'first' }, { label: 'B', description: 'second' }],
    });
    expect(events.some((event) => event.type === 'tool_result' && event.output.includes('B'))).toBe(true);
  }, 30_000);

  it('delivers a message between two steps of a running turn', async () => {
    const run = adapter.run(options('CALL shell {"command":"sleep 2","description":"wait"} END', { bypassPermissions: () => true }));
    let receipt: Promise<unknown> | undefined;
    const events = await collect(run, (event) => {
      if (event.type === 'tool_use' && event.input !== undefined) {
        receipt ??= run.steer!({ prompt: 'STEERED', display: 'steered' }).then((sent) => sent?.settled);
      }
    });
    expect(await receipt).toBe('inserted');
    expect(events.map(({ type }) => type)).toContain('steered');
    expect(events.some((event) => event.type === 'tool_result' && !event.isError)).toBe(true);
    expect(model.seen.some((text) => text.includes('STEERED'))).toBe(true);
  }, 30_000);

  it('stops at once, leaves other sessions alone and can go on afterwards', async () => {
    const run = adapter.run(options('SLOW'));
    const other = collect(adapter.run(options('SLOW too', { cwd: join(root, 'b') })));
    let stoppedAt = 0;
    const events = await collect(run, (event) => {
      if (event.type === 'text' && stoppedAt === 0) {
        stoppedAt = Date.now();
        void run.stop();
      }
    });
    expect(Date.now() - stoppedAt).toBeLessThan(2_000);
    expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
    expect((await other).at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
    const next = await collect(adapter.run(options('hi', { sessionId: sessionOf(events) })));
    expect(next.at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
  }, 40_000);

  it('offers the tools of the bridge without asking, for as long as a person needs', async () => {
    const ask = vi.fn(async () => 'rejected' as const);
    const onCall = vi.fn(async (_args: Record<string, unknown>, _call: ToolCall) => {
      await new Promise((resolve) => { setTimeout(resolve, 1_000); });
      return 'the file arrived';
    });
    onTool = onCall;
    const events = await collect(adapter.run(options('CALL lark_send_file {"path":"note.txt"} END', { onApprovalRequest: ask })));
    expect(model.offered.at(-1)).toContain('lark_send_file');
    expect(model.systems.some((system) => system.includes('ZEBRA guidance'))).toBe(true);
    expect(onCall).toHaveBeenCalledWith({ path: 'note.txt' }, expect.objectContaining({ sessionId: sessionOf(events) }));
    expect(events.some((event) => event.type === 'tool_result' && event.output.includes('the file arrived'))).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  }, 30_000);

  it('tells a waiting tool when the user stops the turn', async () => {
    const aborted = vi.fn();
    const run = adapter.run(options('CALL lark_send_file {"path":"note.txt"} END'));
    onTool = (_args, { signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => { aborted(); resolve('cancelled'); });
      void run.stop();
    });
    const events = await collect(run);
    expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
    await vi.waitFor(() => expect(aborted).toHaveBeenCalled(), { timeout: 5_000 });
  }, 30_000);

  const background = (command: string): string =>
    `CALL subagent {"agent":"general","description":"d","prompt":"TASK ${command}"} END`;

  it('goes on until its subagents are done and lets them ask meanwhile', async () => {
    const ask = vi.fn(async () => {
      // Longer than the turn that started the subagent.
      await new Promise((resolve) => { setTimeout(resolve, 1_500); });
      return 'allowed-once' as const;
    });
    const seen = model.seen.length;
    const events = await collect(adapter.run(options(background('echo from-subagent'), { onApprovalRequest: ask })));
    expect(ask).toHaveBeenCalledTimes(1);
    const later = model.seen.slice(seen);
    expect(later.some((text) => text.includes('from-subagent'))).toBe(true);
    expect(later.some((text) => text.includes('<background-result'))).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
  }, 30_000);

  it('stops the subagents too, and nothing goes on afterwards', async () => {
    const followUps = vi.fn();
    const off = adapter.onFollowUp(followUps);
    const run = adapter.run(options(background('sleep 3; touch too-late'), { bypassPermissions: () => true }));
    setTimeout(() => { void run.stop(); }, 1_500);
    const events = await collect(run);
    expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
    await new Promise((resolve) => { setTimeout(resolve, 2_500); });
    expect(existsSync(join(root, 'a', 'too-late'))).toBe(false);
    expect(followUps).not.toHaveBeenCalled();
    off();
  }, 30_000);

  it('hides credentials from commands, also from those of a subagent', async () => {
    const seen = model.seen.length;
    const bypassPermissions = (): boolean => true;
    await collect(adapter.run(options('CALL shell {"command":"env","description":"x"} END', { bypassPermissions })));
    await collect(adapter.run(options(background('env'), { bypassPermissions })));
    const outputs = model.seen.slice(seen).filter((text) => text.includes('OPENCODE_SESSION_ID='));
    expect(outputs).toHaveLength(2);
    for (const output of outputs) expect(output).not.toMatch(/OPENCODE_(SERVER_)?PASSWORD|OPENCODE_CONFIG_CONTENT|LARK_BOT_/u);
  }, 30_000);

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

  it('does not go on after a stop when a command is slow to end', async () => {
    const followUps = vi.fn();
    const off = adapter.onFollowUp(followUps);
    const run = adapter.run(options(
      `${background('sleep 20')} THEN CALL shell {"command":"trap '' TERM; sleep 8","description":"x"} END`,
      { bypassPermissions: () => true },
    ));
    setTimeout(() => { void run.stop(); }, 3_000);
    const events = await collect(run);
    expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
    await new Promise((resolve) => { setTimeout(resolve, 1_500); });
    expect(followUps).not.toHaveBeenCalled();
    off();
  }, 30_000);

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

  it('knows whether a message that arrives at the end of a turn was read', async () => {
    const run = adapter.run(options('hi'));
    const events = run.events[Symbol.asyncIterator]();
    while ((await events.next()).value?.type !== 'text_end') { /* wait for the end of the answer */ }
    const seen = model.seen.length;
    const outcome = await run.steer!({ prompt: 'JUST IN TIME', display: 'x' }).then((receipt) => receipt?.settled);
    await new Promise((resolve) => { setTimeout(resolve, 500); });
    expect(model.seen.slice(seen).some((text) => text.includes('JUST IN TIME'))).toBe(outcome === 'inserted');
  }, 30_000);

  it('reports how full the context is', async () => {
    const events = await collect(adapter.run(options('hi')));
    expect(events).toContainEqual({ type: 'context_usage', usedTokens: 15, contextWindow: 200_000 });
  }, 20_000);

  it('switches the model of a session', async () => {
    const events = await collect(adapter.run(options('hi')));
    expect(await adapter.selectModel(sessionOf(events), { provider: 'fake', model: 'other' })).toBe(true);
    expect(await adapter.selectModel(sessionOf(events), { provider: 'fake', model: 'other' })).toBe(false);
  }, 20_000);

  it('compacts a conversation and refuses unknown commands', async () => {
    const sessionId = sessionOf(await collect(adapter.run(options('hi'))));
    expect(await adapter.nativeCommand({ ...options(''), sessionId }, '/compact', false)).toEqual({ kind: 'success', text: '' });
    expect(await adapter.nativeCommand({ ...options(''), sessionId }, '/no-such-command', false)).toMatchObject({ kind: 'error' });
  }, 40_000);

  it('ends the run when the server dies and starts a new one for the next message', async () => {
    const run = adapter.run(options('SLOW'));
    const events = await collect(run, (event) => {
      if (event.type === 'text') void serverOf(adapter).then(({ server }) => server.stop());
    });
    expect(events.at(-1)).toMatchObject({ type: 'error', message: 'OpenCode stopped unexpectedly' });
    const next = await collect(adapter.run(options('hi', { sessionId: sessionOf(events) })));
    expect(next.at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
  }, 30_000);

  it('leaves tasks unfinished when the bot itself shuts down', async () => {
    const events: AgentEvent[] = [];
    void (async () => { for await (const event of adapter.run(options('SLOW')).events) events.push(event); })();
    await vi.waitFor(() => expect(events.some(({ type }) => type === 'text')).toBe(true), { timeout: 10_000 });
    await adapter.dispose();
    expect(events.some(({ type }) => type === 'done' || type === 'error')).toBe(false);
  }, 30_000);

  it('leaves a task unfinished that was only starting when the bot shuts down', async () => {
    for (const delay of [100, 500, 900]) {
      const starting = create();
      const events: AgentEvent[] = [];
      void (async () => { for await (const event of starting.run(options('hi')).events) events.push(event); })();
      await new Promise((resolve) => { setTimeout(resolve, delay); });
      await starting.dispose();
      expect(events.filter(({ type }) => type === 'error')).toEqual([]);
    }
  }, 30_000);
});
