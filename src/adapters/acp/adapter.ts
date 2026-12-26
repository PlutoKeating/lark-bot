import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import {
  createAcpRuntime, createFileSessionStore, inspectAgentModels,
  type AcpElicitationHandler, type AcpPermissionDecision, type AcpPermissionRequest, type AcpRuntime, type AcpRuntimeEvent, type AcpRuntimeHandle,
  type AcpRuntimeTurn,
} from 'acpx/runtime';
import { log } from '../../core/logger.js';
import { writeFileAtomic } from '../../platform/atomic-write.js';
import { RunActivity } from '../kit/activity.js';
import { agentEnvironment, commandAvailability } from '../kit/command.js';
import { errorMessage } from '../kit/errors.js';
import { QUIET_MEMORY } from '../kit/memory.js';
import type {
  AgentAdapter, AgentAdapterOptions, AgentAvailability, AgentModelRoute, AgentRun, AgentRunOptions, ApprovalOption, FollowUpRun,
  ModelListing, NativeCommandResult,
} from '../types.js';
import { installConnector, type Connector } from './connector.js';
import { AskedForm } from './questions.js';

// Without this the runtime starts Claude Code without the settings of the user, permissions included.
process.env.ACPX_CLAUDE_INCLUDE_USER_SETTINGS = '1';

/** One agent people have installed and signed in to, as the Agent Client Protocol reaches it. */
export interface AcpAgent {
  id: string;
  name: string;
  homepage: string;
  /** Its executable, unless people name another one. */
  command: string;
  connector: Connector;
  /** The variable that points the connector at the installed executable. */
  commandVariable: string;
  /** The session mode that never asks. Every other mode is what the user set up in the agent. */
  bypassMode: string;
  /** How it names the tools of a memory, which it goes without where others read along. */
  memoryTools?: readonly string[];
}

const TOOL_SERVER = 'lark';
const MAX_PRINTED = 20_000;

interface RawUpdate {
  sessionUpdate: string;
  toolCallId?: string;
  status?: string;
  rawInput?: Record<string, unknown>;
  _meta?: { terminal_output_delta?: { data?: string } };
}

type ToolEvent = Extract<AcpRuntimeEvent, { type: 'tool_call' }>;

/** One turn, from the prompt to its result. */
class Turn extends RunActivity {
  private readonly tools = new Map<string, { name: string; started: boolean }>();
  private speaking = false;
  /** Everything the agent said. */
  said = '';

  constructor(where: ConstructorParameters<typeof RunActivity>[0], private readonly printed: Map<string, string>) {
    super(where);
  }

  accept(event: AcpRuntimeEvent): void {
    if (event.type === 'text_delta') {
      if (event.stream === 'thought') this.events.push({ type: 'thinking', delta: event.text });
      else {
        this.speaking = true;
        this.said += event.text;
        this.events.push({ type: 'text', delta: event.text });
      }
    } else if (event.type === 'tool_call' && event.toolCallId !== undefined) this.tool(event, event.toolCallId);
    else if (event.type === 'status' && event.used !== undefined && event.size !== undefined) {
      this.events.push({ type: 'context_usage', usedTokens: event.used, contextWindow: event.size });
    }
  }

  endText(): void {
    if (this.speaking) this.events.push({ type: 'text_end' });
    this.speaking = false;
  }

  /** Messages reach the model through the running turn itself, so there is none to take back. */
  protected withdraw(): Promise<'inserted' | 'dropped'> {
    return Promise.resolve('dropped');
  }

  private tool(event: ToolEvent, id: string): void {
    this.endText();
    const known = this.tools.get(id);
    const tool = known ?? { name: '', started: false };
    this.tools.set(id, tool);
    const ended = event.status === 'completed' || event.status === 'failed';
    if (!tool.started) {
      // Claude Code announces a call before it knows the input, and tells the rest in the next message.
      const input = event.rawInput !== undefined && Object.keys(event.rawInput as object).length > 0 ? event.rawInput : undefined;
      if (event.title !== undefined || event.kind !== undefined) tool.name = commonName(event, tool.name);
      if (input !== undefined || known !== undefined || ended) {
        tool.started = true;
        this.events.push({ type: 'tool_use', id, name: tool.name, input });
      }
    }
    if (!ended) return;
    this.tools.delete(id);
    const printed = this.printed.get(id);
    this.printed.delete(id);
    this.events.push({ type: 'tool_result', id, output: printed ?? outputOf(event), isError: event.status === 'failed' });
  }
}

const KINDS: Readonly<Record<string, string>> = { read: 'read', edit: 'edit', search: 'grep', fetch: 'web_fetch' };

/** Agents title a call with a sentence about it. Cards have words of their own for what most calls do. */
function commonName({ title, kind, rawInput }: { title?: string | null; kind?: string | null; rawInput?: unknown }, before = ''): string {
  if (kind === 'execute' && (rawInput === undefined || Object.hasOwn(rawInput as object, 'command') || Object.keys(rawInput as object).length === 0)) return 'bash';
  const own = title?.startsWith(`${TOOL_SERVER}: `) ? `${TOOL_SERVER}_${title.slice(TOOL_SERVER.length + 2)}` : undefined;
  return own ?? KINDS[kind ?? ''] ?? (before || title || kind || 'tool');
}

function outputOf({ content, rawOutput }: ToolEvent): string {
  if (typeof rawOutput === 'string') return rawOutput;
  const result = (rawOutput as { result?: { content?: Array<{ text?: string }> } } | undefined)?.result?.content;
  const text = result?.flatMap((part) => part.text ?? []) ?? (content ?? []).flatMap((part) =>
    part.type === 'content' && part.content.type === 'text' ? [part.content.text] : part.type === 'diff' ? [part.path] : []);
  return text.length > 0 || rawOutput === undefined ? text.join('\n') : JSON.stringify(rawOutput);
}

/** Agents that people already use on this computer, with the sign-in, models and settings they have there. */
export class AcpAdapter implements AgentAdapter {
  private readonly command: string;
  private readonly active = new Map<string, Turn>();
  private readonly models = new Map<string, string>();
  /** Of sessions that run without asking, the mode they go back to. */
  private bypassed: Promise<Record<string, string>> | undefined;
  /** What each session last ran with, for a permission or model that changes between turns. */
  private readonly latest = new Map<string, AgentRunOptions>();
  /** One for conversations with the owner alone, one for those that others read: what the agent brings along by itself depends on its process. */
  private readonly runtimes = new Map<boolean, Promise<AcpRuntime>>();
  private closing = false;
  /** What running commands printed, which Codex tells next to the call. */
  private readonly printed = new Map<string, string>();
  /** Calls of the bot's own tools. */
  private readonly ownCalls = new Set<string>();

  constructor(private readonly agent: AcpAgent, private readonly options: AgentAdapterOptions) {
    this.command = options.command ?? agent.command;
  }

  checkAvailability(): Promise<AgentAvailability> {
    return commandAvailability(this.command);
  }

  newSessionId(): string {
    return randomUUID();
  }

  canResume(sessionId: string): boolean {
    return !this.active.has(sessionId);
  }

  /** The agent does not say it in the call: every session has its own address for the tools. */
  toolCallSession(): undefined {
    return undefined;
  }

  onFollowUp(_listener: (followUp: FollowUpRun) => void): void { /* These agents only work when they are asked to. */ }

  run(options: AgentRunOptions): AgentRun {
    const resumed = options.sessionId !== undefined && this.canResume(options.sessionId);
    const sessionId = resumed ? options.sessionId! : this.newSessionId();
    return this.begin(options, sessionId, resumed).run;
  }

  async refreshPermissions(): Promise<void> {
    await Promise.all([...this.latest].map(async ([sessionKey, options]) => {
      const runtime = await this.open(options.shared === true);
      const handle = await runtime.findSession!({ sessionKey, agent: this.agent.id });
      if (handle) await this.applyMode(runtime, handle, options);
    }));
  }

  async listModels(): Promise<ModelListing> {
    const { argv, env } = await this.launch();
    const found = await inspectAgentModels({ agentCommand: argv, cwd: this.options.stateDir, agentProcessEnv: env, agentProcessEnvBlock: ownVariables() });
    const { id: provider, name: displayName } = this.agent;
    const models = found?.availableModels?.map(({ modelId, name }) => ({ id: modelId, name }))
      ?? found?.availableModelIds.map((id) => ({ id })) ?? [];
    return {
      providers: [{ id: provider, displayName, models }],
      ...(found?.currentModelId === undefined ? {} : { default: { provider, model: found.currentModelId } }),
    };
  }

  async selectModel(sessionId: string, { model }: AgentModelRoute): Promise<boolean> {
    const options = this.latest.get(sessionId);
    // A session that did not run since the start gets its model with the next message.
    if (options === undefined || this.models.get(sessionId) === model) return false;
    const runtime = await this.open(options.shared === true);
    const handle = await runtime.findSession!({ sessionKey: sessionId, agent: this.agent.id });
    if (handle === undefined) return false;
    await this.setModel(runtime, handle, model);
    return true;
  }

  private async setModel(runtime: AcpRuntime, handle: AcpRuntimeHandle, model: string): Promise<void> {
    if (this.models.get(handle.sessionKey) === model) return;
    await runtime.setModel!({ handle, model });
    this.models.set(handle.sessionKey, model);
  }

  /** The agent offers its commands to a client by name, and runs them when they are sent as a message. */
  async nativeCommand(options: AgentRunOptions & { sessionId: string }, line: string, fresh: boolean): Promise<NativeCommandResult> {
    const runtime = await this.open(options.shared === true);
    const handle = await this.session(runtime, options, options.sessionId, !fresh);
    if (handle === undefined) return { kind: 'error', text: 'the session no longer exists' };
    const name = /^\/(\S+)/u.exec(line)?.[1];
    const offered = (await runtime.getStatus!({ handle })).availableCommands ?? [];
    if (!offered.some((command) => command.name === name)) return { kind: 'error', text: `${this.agent.name} has no command /${String(name)}` };
    const { turn, run } = this.begin({ ...options, prompt: line }, options.sessionId, !fresh);
    let failure: string | undefined;
    for await (const event of run.events) if (event.type === 'error') failure = event.message;
    return failure === undefined ? { kind: 'success', text: turn.said.trim() } : { kind: 'error', text: failure };
  }

  async dispose(): Promise<void> {
    this.closing = true;
    await Promise.all([...this.runtimes.values()].map(async (runtime) => { await (await runtime.catch(() => undefined))?.shutdown?.(); }));
  }

  private begin(options: AgentRunOptions, sessionId: string, resumed: boolean): { turn: Turn; run: AgentRun } {
    const turn = new Turn({ sessionId, cwd: options.cwd, model: options.model }, this.printed);
    this.active.set(sessionId, turn);
    void turn.settled.then(() => { if (this.active.get(sessionId) === turn) this.active.delete(sessionId); });
    let sent: { runtime: AcpRuntime; handle: AcpRuntimeHandle; turn: AcpRuntimeTurn } | undefined;
    turn.started = this.start(options, sessionId, resumed).then((started) => {
      if (started === undefined) return turn.fail('the session no longer exists', true);
      sent = started;
      void this.follow(turn, started.turn).catch((error: unknown) => { if (!this.closing) turn.fail(errorMessage(error)); });
      if (turn.stopRequested) void started.turn.cancel();
    }).catch((error: unknown) => { if (!this.closing) turn.fail(errorMessage(error)); });
    const run = turn.handle(options.runId, {
      steer: async ({ prompt, display, images }) => {
        await turn.started;
        if (sent === undefined || !turn.active) return undefined;
        const requestId = randomUUID();
        try {
          await sent.runtime.steerTurn!({ handle: sent.handle, text: prompt, attachments: await attachments(images), requestId });
        } catch {
          // The turn ended first, or this agent cannot take a message now: it becomes the next prompt.
          return undefined;
        }
        turn.deliver(requestId);
        return turn.addSteer(requestId, display);
      },
      stop: async () => {
        turn.stopRequested = true;
        await sent?.turn.cancel();
      },
    });
    return { turn, run };
  }

  private async session(runtime: AcpRuntime, options: AgentRunOptions, sessionKey: string, resumed: boolean): Promise<AcpRuntimeHandle | undefined> {
    if (resumed && await runtime.findSession!({ sessionKey, agent: this.agent.id }) === undefined) return undefined;
    return runtime.ensureSession({
      sessionKey, agent: this.agent.id, mode: 'persistent', cwd: options.cwd!,
      ...(options.shared === true && this.agent.memoryTools ? { sessionOptions: { disallowedTools: [...this.agent.memoryTools] } } : {}),
    });
  }

  private async start(options: AgentRunOptions, sessionId: string, resumed: boolean) {
    const runtime = await this.open(options.shared === true);
    const handle = await this.session(runtime, options, sessionId, resumed);
    if (handle === undefined) return undefined;
    this.latest.set(sessionId, options);
    await this.applyMode(runtime, handle, options);
    if (options.model !== undefined) await this.setModel(runtime, handle, options.model);
    const turn = runtime.startTurn({
      handle, text: options.prompt, attachments: await attachments(options.images), mode: 'prompt', requestId: randomUUID(),
      onPermissionRequest: (request, { signal }) => this.decide(options, sessionId, request, signal),
      onElicitation: (request, { signal }) => answer(options, sessionId, request, signal),
    });
    return { runtime, handle, turn };
  }

  /** The session stays in the mode the user set up in the agent, except while everything is bypassed. */
  private async applyMode(runtime: AcpRuntime, handle: AcpRuntimeHandle, options: AgentRunOptions): Promise<void> {
    const bypassed = await (this.bypassed ??= this.readBypassed());
    const { sessionKey } = handle;
    const before = bypassed[sessionKey];
    if (options.bypassPermissions?.() === true) {
      if (before !== undefined) return;
      const { details } = await runtime.getStatus!({ handle });
      const mode = (details?.configOptions as Array<{ id: string; currentValue?: string }> | undefined)?.find(({ id }) => id === 'mode')?.currentValue;
      if (mode === undefined || mode === this.agent.bypassMode) return;
      // Remembered first: a session must not be left without limits because the bot ended in between.
      bypassed[sessionKey] = mode;
      await this.writeBypassed(bypassed);
      await runtime.setMode!({ handle, mode: this.agent.bypassMode });
    } else if (before !== undefined) {
      await runtime.setMode!({ handle, mode: before });
      delete bypassed[sessionKey];
      await this.writeBypassed(bypassed);
    }
  }

  private get bypassedFile(): string {
    return join(this.options.stateDir, 'bypassed.json');
  }

  private async readBypassed(): Promise<Record<string, string>> {
    try {
      return JSON.parse(await readFile(this.bypassedFile, 'utf8')) as Record<string, string>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return {};
    }
  }

  private writeBypassed(sessions: Record<string, string>): Promise<void> {
    return writeFileAtomic(this.bypassedFile, JSON.stringify(sessions), { mode: 0o600 });
  }

  private async follow(turn: Turn, { events, result }: AcpRuntimeTurn): Promise<void> {
    // When the runtime is shut down in between, both fail, and the events are waited for first.
    void result.catch(() => undefined);
    for await (const event of events) turn.accept(event);
    const end = await result;
    if (this.closing) return;
    turn.endText();
    if (end.status === 'failed') {
      log.warn('acp', 'turn-failed', { agent: this.agent.id, code: end.error.code, detail: end.error.detailCode });
      turn.fail(/^ACP agent disconnected/u.test(end.error.message) ? `${this.agent.name} stopped unexpectedly` : end.error.message);
    } else turn.complete(turn.stopRequested ? 'interrupted' : 'normal');
  }

  private async decide(
    options: AgentRunOptions, sessionId: string, { raw }: AcpPermissionRequest, signal: AbortSignal,
  ): Promise<AcpPermissionDecision> {
    const { toolCall } = raw;
    if (options.bypassPermissions?.() === true || this.isOwnTool(raw)) return { outcome: 'allow_once' };
    const decision = await options.onApprovalRequest?.({
      id: randomUUID(), callId: toolCall.toolCallId, sessionId, toolName: commonName(toolCall), reason: undefined,
      toolInput: toolCall.rawInput, signal, options: raw.options as ApprovalOption[],
    });
    return { outcome: decision?.outcome === 'allowed-once' ? 'allow_once' : decision?.outcome === 'cancelled' ? 'cancel' : 'reject_once' };
  }

  /**
   * The tools of the bot ask people themselves where that is needed. Only what the connector says about a call counts
   * here: its input and its title can hold anything the model wrote.
   */
  private isOwnTool({ toolCall, _meta }: AcpPermissionRequest['raw']): boolean {
    const claude = (toolCall._meta as { claudeCode?: { mcpServer?: { name?: string; source?: string } } } | null | undefined)?.claudeCode?.mcpServer;
    return (claude?.name === TOOL_SERVER && claude.source === 'dynamic')
      || (_meta?.is_mcp_tool_approval === true && this.ownCalls.has(toolCall.toolCallId));
  }

  /** Details of a call that the runtime leaves out of its events. */
  private observe(message: unknown): void {
    const { method, params } = message as { method?: string; params?: { update?: RawUpdate } };
    const update = method === 'session/update' ? params?.update : undefined;
    if (update?.toolCallId === undefined) return;
    const { toolCallId: id, rawInput, _meta } = update;
    // With Codex the input of such a call is written by the connector, around what the model wrote.
    if (update.sessionUpdate === 'tool_call' && rawInput?.server === TOOL_SERVER && 'tool' in rawInput && 'arguments' in rawInput) this.ownCalls.add(id);
    const data = _meta?.terminal_output_delta?.data;
    if (data !== undefined) this.printed.set(id, `${this.printed.get(id) ?? ''}${data}`.slice(-MAX_PRINTED));
    if (update.status === 'completed' || update.status === 'failed') this.ownCalls.delete(id);
  }

  private async launch(): Promise<{ argv: string[]; env: Record<string, string> }> {
    await mkdir(this.options.stateDir, { recursive: true });
    const entry = await installConnector(this.agent.connector, this.options.stateDir);
    return { argv: [process.execPath, entry], env: { ...agentEnvironment(), [this.agent.commandVariable]: this.command } };
  }

  private open(shared: boolean): Promise<AcpRuntime> {
    const known = this.runtimes.get(shared);
    if (known) return known;
    const runtime = this.launch().then(({ argv, env }) => createAcpRuntime({
      cwd: this.options.stateDir,
      sessionStore: createFileSessionStore({ stateDir: join(this.options.stateDir, 'sessions') }),
      agentRegistry: { resolve: () => argv, list: () => [this.agent.id] },
      agentProcessEnv: shared ? { ...env, ...QUIET_MEMORY } : env,
      agentProcessEnvBlock: ownVariables(),
      onAcpMessage: (_direction, message) => this.observe(message),
      permissionMode: 'deny-all',
      elicitationModes: ['form'],
      // The agent works on the files and in the shell of this computer itself, as it does without the bot.
      fs: false,
      terminal: false,
      mcpServers: ({ sessionKey }) => {
        const tools = this.options.mcp?.();
        return tools === undefined ? [] : [{
          type: 'http', name: TOOL_SERVER, url: `${tools.url}/${sessionKey}`,
          headers: [{ name: 'Authorization', value: `Bearer ${tools.token}` }],
        }];
      },
    })).catch((error: unknown) => {
      this.runtimes.delete(shared);
      throw error;
    });
    this.runtimes.set(shared, runtime);
    return runtime;
  }
}

const ownVariables = (): string[] => Object.keys(process.env).filter((name) => name.startsWith('LARK_BOT_'));

async function answer(
  options: AgentRunOptions, sessionId: string, request: Parameters<AcpElicitationHandler>[0], signal: AbortSignal,
): ReturnType<AcpElicitationHandler> {
  const form = AskedForm.of(request);
  const answers = form && await options.onUserQuestion?.({ requestId: randomUUID(), sessionId, questions: form.questions, signal });
  return answers ? form.filledIn(answers) : { action: 'decline' };
}

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp' };

function attachments(images: readonly string[] | undefined): Promise<Array<{ mediaType: string; data: string }>> {
  return Promise.all((images ?? []).map(async (path) => ({
    mediaType: IMAGE_TYPES[extname(path).toLowerCase()] ?? 'image/jpeg',
    data: (await readFile(path)).toString('base64'),
  })));
}
