import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter, AgentDefinition, AgentEvent, AgentModelRoute, AgentRunOptions } from '../../src/adapters/types.js';
import { ToolServer, type ToolCall } from '../../src/notify/tool-server.js';
import { startFakeModel, type FakeModel } from '../fixtures/fake-model.js';
import { collect, sessionOf, textOf } from '../fixtures/runs.js';

/** What the contract has to know about one agent: how to install it in a home of its own and how to name its tools. */
export interface AgentUnderTest {
  definition: AgentDefinition;
  command: string;
  /**
   * Give the agent a home of its own under `root` whose only model is the one at `modelUrl`, and where the user
   * wants to be asked before every shell command and before nothing else.
   */
  useHome(root: string, modelUrl: string): Promise<void>;
  model: AgentModelRoute;
  otherModel: AgentModelRoute;
  contextWindow: number;
  shellTool: string;
  /** How the model itself calls that tool, where cards use another name for it. */
  modelShell?: { shellTool: string; shellArgument?: string };
  /** What the model reads after a refusal, for an agent that words it itself. */
  refusal?: RegExp;
  /** Orders for the fake model, see `startFakeModel`. */
  shell(command: string): string;
  read(path: string): string;
  question(question: string, options: Array<[label: string, description: string]>): string;
  /** A subagent that runs a command while the turn that started it goes on. */
  background(command: string): string;
  bridgeToolName(name: string): string;
  bridgeTool(name: string, args: Record<string, unknown>): string;
  /** What the commands of the agent must not find in their environment. */
  credentials: RegExp;
  /** Let the agent die as if it had crashed. */
  kill(adapter: AgentAdapter): Promise<void>;
}

/** What the bot relies on, whichever agent does the work. Drives the installed agent with a model that needs no network. */
export function describeAgentContract(name: string, agent: AgentUnderTest): void {
  describe.runIf(process.env.LARK_BOT_E2E === '1')(`${name} keeps the agent contract`, () => {
    let root: string;
    let model: FakeModel;
    let adapter: AgentAdapter;
    let tools: ToolServer;
    /** What the bridge's one tool does in the current test. */
    let onTool: (args: Record<string, unknown>, call: ToolCall) => Promise<string>;

    const create = (): AgentAdapter => agent.definition.create({
      command: agent.command, stateDir: join(root, 'state'), mcp: () => ({ url: tools.url!, token: tools.token }),
    });
    const options = (prompt: string, extra: Partial<AgentRunOptions> = {}): AgentRunOptions => ({
      runId: prompt, runtimeKey: 'scope', prompt, cwd: join(root, 'a'), sessionId: undefined,
      ...agent.model, images: undefined, stopGraceMs: undefined,
      onApprovalRequest: async () => ({ outcome: 'rejected' }), ...extra,
    });

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), 'lark-bot-contract-'));
      vi.stubEnv('LARK_BOT_APP_SECRET', 'secret-of-the-bot');
      model = await startFakeModel(agent.modelShell ?? { shellTool: agent.shellTool });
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
      await Promise.all([mkdir(join(root, 'a')), mkdir(join(root, 'b')), agent.useHome(root, model.url)]);
      adapter = create();
    }, 60_000);

    afterAll(async () => {
      await adapter.dispose();
      await tools.stop();
      await model.close();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    });

    it('knows its version and its models', async () => {
      expect(await adapter.checkAvailability()).toEqual({ ok: true, error: undefined, version: expect.stringMatching(/\d+\.\d+/u) });
      const listing = await adapter.listModels();
      const offered = listing.providers.find(({ id }) => id === agent.model.provider);
      expect(offered?.models.map(({ id }) => id)).toEqual(expect.arrayContaining([agent.model.model, agent.otherModel.model]));
      expect(listing.default).toEqual(agent.model);
    }, 60_000);

    it('says so when it is not installed', async () => {
      const missing = agent.definition.create({ command: join(root, 'nowhere'), stateDir: join(root, 'state') });
      expect(await missing.checkAvailability()).toEqual({ ok: false, error: expect.any(String), version: undefined });
      await missing.dispose();
    });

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

    it('asks where the user configured it to ask, and follows the answer', async () => {
      const ask = vi.fn<NonNullable<AgentRunOptions['onApprovalRequest']>>()
        .mockResolvedValueOnce({ outcome: 'allowed-once' })
        .mockResolvedValueOnce({ outcome: 'rejected', denial: 'no ZEBRA today' });
      const order = agent.shell('echo from-shell');
      const allowed = await collect(adapter.run(options(order, { onApprovalRequest: ask })));
      expect(ask.mock.calls[0]![0]).toMatchObject({ toolName: agent.shellTool });
      expect(JSON.stringify(ask.mock.calls[0]![0].toolInput)).toContain('echo from-shell');
      expect(allowed).toContainEqual({ type: 'tool_result', id: expect.any(String), output: expect.stringContaining('from-shell'), isError: false });
      const rejected = await collect(adapter.run(options(order, { onApprovalRequest: ask })));
      expect(rejected.some((event) => event.type === 'tool_result' && event.output.includes('from-shell'))).toBe(false);
      expect(ask).toHaveBeenCalledTimes(2);
      expect(model.seen.at(-1)).toMatch(agent.refusal ?? /no ZEBRA today/u);
    }, 30_000);

    it('asks about nothing the user lets it do, and about nothing at all while permissions are bypassed', async () => {
      const ask = vi.fn<NonNullable<AgentRunOptions['onApprovalRequest']>>(async () => ({ outcome: 'rejected' }));
      await writeFile(join(root, 'a', 'note.txt'), 'the note');
      const read = await collect(adapter.run(options(agent.read(join(root, 'a', 'note.txt')), { onApprovalRequest: ask })));
      expect(read.some((event) => event.type === 'tool_result' && event.output.includes('the note'))).toBe(true);
      await collect(adapter.run(options(agent.shell('echo x'), { onApprovalRequest: ask, bypassPermissions: () => true })));
      expect(ask).not.toHaveBeenCalled();
    }, 30_000);

    it('adds nothing to the system prompt but the notes that come with the tools', async () => {
      await collect(adapter.run(options('hi')));
      expect(model.systems.at(-1)).toContain('ZEBRA guidance');
      expect(model.seen.at(-1)).toContain('hi');
      expect(model.systems.at(-1)).not.toMatch(/approve[sd]? (the|a) plan|request_plan|smallest set of questions/iu);
    }, 30_000);

    it('tells a memory of its owner to stay quiet where others read along, and only there', async () => {
      const print = agent.shell('printenv GLEANIT_MANAGED_RUN || echo nobody');
      const seen = async (shared: boolean): Promise<string> => {
        const events = await collect(adapter.run(options(print, { shared, bypassPermissions: () => true })));
        return events.map((event) => event.type === 'tool_result' ? event.output : '').join('');
      };
      expect(await seen(true)).toContain('hailit-shared');
      expect(await seen(false)).toContain('nobody');
    }, 60_000);

    it('turns a question into choices and hands the answer back', async () => {
      const onUserQuestion = vi.fn<NonNullable<AgentRunOptions['onUserQuestion']>>(async ({ questions }) =>
        [{ id: questions[0]!.id, selected: ['B'] }]);
      await collect(adapter.run(options(
        agent.question('Which one?', [['A', 'first'], ['B', 'second']]),
        { onUserQuestion },
      )));
      expect(onUserQuestion.mock.calls[0]![0].questions[0]).toMatchObject({
        question: expect.stringContaining('Which one?'), multiSelect: false,
        options: [{ label: 'A', description: 'first' }, { label: 'B', description: 'second' }],
      });
      expect(model.seen.at(-1)).toMatch(/\bB\b/u);
    }, 30_000);

    it('delivers a message between two steps of a running turn', async () => {
      const run = adapter.run(options(agent.shell('sleep 2'), { bypassPermissions: () => true }));
      let receipt: Promise<unknown> | undefined;
      const events = await collect(run, (event) => {
        if (event.type === 'tool_use' && event.input !== undefined) {
          receipt ??= run.steer({ prompt: 'STEERED', display: 'steered' }).then((sent) => sent?.settled);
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

    it('offers the tools of the bridge, for as long as a person needs', async () => {
      const ask = vi.fn<NonNullable<AgentRunOptions['onApprovalRequest']>>(async () => ({ outcome: 'allowed-once' }));
      const onCall = vi.fn(async (_args: Record<string, unknown>, _call: ToolCall) => {
        await new Promise((resolve) => { setTimeout(resolve, 1_000); });
        return 'the file arrived';
      });
      onTool = onCall;
      const events = await collect(adapter.run(options(agent.bridgeTool('send_file', { path: 'note.txt' }), { onApprovalRequest: ask })));
      // Some agents name a tool first and describe it when the model looks for it.
      expect([...model.offered.at(-1)!, ...model.systems].some((text) => text.includes(agent.bridgeToolName('send_file')))).toBe(true);
      expect(model.systems.some((system) => system.includes('ZEBRA guidance'))).toBe(true);
      expect(onCall).toHaveBeenCalledWith({ path: 'note.txt' }, expect.objectContaining({ sessionId: sessionOf(events) }));
      expect(events.some((event) => event.type === 'tool_result' && event.output.includes('the file arrived'))).toBe(true);
      expect(ask).not.toHaveBeenCalled();
    }, 30_000);

    it('tells a waiting tool when the user stops the turn', async () => {
      const aborted = vi.fn();
      const run = adapter.run(options(agent.bridgeTool('send_file', { path: 'note.txt' })));
      onTool = (_args, { signal }) => new Promise((resolve) => {
        signal.addEventListener('abort', () => { aborted(); resolve('cancelled'); });
        void run.stop();
      });
      const events = await collect(run);
      expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
      await vi.waitFor(() => expect(aborted).toHaveBeenCalled(), { timeout: 5_000 });
    }, 30_000);


    it('goes on until its subagents are done and lets them ask meanwhile', async () => {
      const ask = vi.fn<NonNullable<AgentRunOptions['onApprovalRequest']>>(async () => {
        // Longer than the turn that started the subagent.
        await new Promise((resolve) => { setTimeout(resolve, 1_500); });
        return { outcome: 'allowed-once' };
      });
      const seen = model.seen.length;
      const events = await collect(adapter.run(options(agent.background('echo from-subagent'), { onApprovalRequest: ask })));
      expect(ask).toHaveBeenCalledOnce();
      const later = model.seen.slice(seen);
      expect(later.some((text) => text.includes('from-subagent'))).toBe(true);
      expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'normal' });
    }, 30_000);

    it('stops the subagents too, and nothing goes on afterwards', async () => {
      const followUps = vi.fn();
      adapter.onFollowUp(followUps);
      const run = adapter.run(options(agent.background('sleep 3; touch too-late'), { bypassPermissions: () => true }));
      setTimeout(() => { void run.stop(); }, 1_500);
      const events = await collect(run);
      expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
      await new Promise((resolve) => { setTimeout(resolve, 2_500); });
      expect(existsSync(join(root, 'a', 'too-late'))).toBe(false);
      expect(followUps).not.toHaveBeenCalled();
    }, 30_000);

    it('hides credentials from commands, also from those of a subagent', async () => {
      const seen = model.seen.length;
      const bypassPermissions = (): boolean => true;
      await collect(adapter.run(options(agent.shell('env'), { bypassPermissions })));
      await collect(adapter.run(options(agent.background('env'), { bypassPermissions })));
      const outputs = model.seen.slice(seen).filter((text) => text.includes('PATH='));
      expect(outputs).toHaveLength(2);
      for (const output of outputs) expect(output).not.toMatch(agent.credentials);
    }, 30_000);

    it('does not go on after a stop when a command is slow to end', async () => {
      const followUps = vi.fn();
      adapter.onFollowUp(followUps);
      const run = adapter.run(options(
        `${agent.background('sleep 20')} THEN ${agent.shell("trap '' TERM; sleep 8")}`,
        { bypassPermissions: () => true },
      ));
      setTimeout(() => { void run.stop(); }, 3_000);
      const events = await collect(run);
      expect(events.at(-1)).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
      await new Promise((resolve) => { setTimeout(resolve, 1_500); });
      expect(followUps).not.toHaveBeenCalled();
    }, 30_000);

    it('knows whether a message that arrives at the end of a turn was read', async () => {
      const run = adapter.run(options('hi'));
      const events = run.events[Symbol.asyncIterator]();
      while ((await events.next()).value?.type !== 'text_end') { /* wait for the end of the answer */ }
      const seen = model.seen.length;
      const outcome = await run.steer({ prompt: 'JUST IN TIME', display: 'x' }).then((receipt) => receipt?.settled);
      await new Promise((resolve) => { setTimeout(resolve, 500); });
      expect(model.seen.slice(seen).some((text) => text.includes('JUST IN TIME'))).toBe(outcome === 'inserted');
    }, 30_000);

    it('reports how full the context is', async () => {
      const events = await collect(adapter.run(options('hi')));
      expect(events).toContainEqual({ type: 'context_usage', usedTokens: 15, contextWindow: agent.contextWindow });
    }, 20_000);

    it('switches the model of a session', async () => {
      const events = await collect(adapter.run(options('hi')));
      expect(await adapter.selectModel(sessionOf(events), { ...agent.otherModel })).toBe(true);
      expect(await adapter.selectModel(sessionOf(events), { ...agent.otherModel })).toBe(false);
    }, 20_000);

    it('compacts a conversation and refuses unknown commands', async () => {
      const sessionId = sessionOf(await collect(adapter.run(options('hi'))));
      expect(await adapter.nativeCommand!({ ...options(''), sessionId }, '/compact', false)).toMatchObject({ kind: 'success' });
      expect(await adapter.nativeCommand!({ ...options(''), sessionId }, '/no-such-command', false)).toMatchObject({ kind: 'error' });
    }, 40_000);

    it('ends the run when the server dies and starts a new one for the next message', async () => {
      const run = adapter.run(options('SLOW'));
      const events = await collect(run, (event) => {
        if (event.type === 'text') void agent.kill(adapter);
      });
      expect(events.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('stopped unexpectedly') });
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
}
