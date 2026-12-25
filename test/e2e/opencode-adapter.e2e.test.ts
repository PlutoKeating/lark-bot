import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OpenCodeAdapter } from '../../src/adapters/opencode/adapter.js';
import type { AgentEvent, AgentRun, AgentRunOptions } from '../../src/adapters/types.js';
import { ToolServer, type ToolCall } from '../../src/notify/tool-server.js';
import { startFakeModel, type FakeModel } from '../fixtures/fake-model.js';

/** The connection is private; only a dying server needs it from outside. */
function serverOf(adapter: OpenCodeAdapter): Promise<{ server: { stop(): Promise<void> } }> {
  return (adapter as unknown as { connection: Promise<{ server: { stop(): Promise<void> } }> }).connection;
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
    const config = join(root, 'home', '.config', 'opencode');
    await Promise.all([mkdir(join(root, 'a'), { recursive: true }), mkdir(join(root, 'b'), { recursive: true }), mkdir(config, { recursive: true })]);
    await writeFile(join(config, 'opencode.json'), JSON.stringify({
      model: 'fake/fake',
      provider: {
        fake: {
          name: 'Fake', npm: '@ai-sdk/openai-compatible',
          options: { baseURL: model.url, apiKey: 'x' }, models: { fake: { name: 'Fake' }, other: { name: 'Other' } },
        },
      },
    }));
    for (const [key, value] of Object.entries({
      HOME: join(root, 'home'), XDG_CONFIG_HOME: '', XDG_DATA_HOME: '', XDG_STATE_HOME: '', XDG_CACHE_HOME: '',
      OPENCODE_DISABLE_MODELS_FETCH: '1',
    })) vi.stubEnv(key, value || undefined);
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
});
