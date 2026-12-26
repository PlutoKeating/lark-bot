import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import {
  createAcpRuntime, createFileSessionStore, inspectAgentModels,
  type AcpPermissionDecision, type AcpPermissionRequest, type AcpRuntime, type AcpRuntimeEvent, type AcpRuntimeHandle, type AcpRuntimeTurn,
} from 'acpx/runtime';
import { toolRisk } from '../../policy/tool-policy.js';
import { RunActivity } from '../kit/activity.js';
import { agentEnvironment, commandAvailability } from '../kit/command.js';
import { errorMessage } from '../kit/errors.js';
import type {
  AgentAdapter, AgentAdapterOptions, AgentAvailability, AgentModelRoute, AgentRun, AgentRunOptions, ApprovalOption, FollowUpRun,
  ModelListing,
} from '../types.js';
import { installConnector, type Connector } from './connector.js';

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
  /** Session modes: one that asks before it changes anything, and one that never asks. */
  modes: { ask: string; bypass: string };
}

const TOOL_SERVER = 'lark';

/** One turn, from the prompt to its result. */
class Turn extends RunActivity {
  private readonly tools = new Map<string, { name: string; started: boolean }>();
  private speaking = false;

  accept(event: AcpRuntimeEvent): void {
    if (event.type === 'text_delta') {
      if (event.stream === 'thought') this.events.push({ type: 'thinking', delta: event.text });
      else {
        this.speaking = true;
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

  private tool(event: Extract<AcpRuntimeEvent, { type: 'tool_call' }>, id: string): void {
    this.endText();
    let tool = this.tools.get(id);
    if (tool === undefined) this.tools.set(id, tool = { name: event.title ?? event.kind ?? 'tool', started: false });
    if (!tool.started && event.rawInput !== undefined) {
      tool.started = true;
      this.events.push({ type: 'tool_use', id, name: tool.name, input: event.rawInput });
    }
    if (event.status !== 'completed' && event.status !== 'failed') return;
    if (!tool.started) this.events.push({ type: 'tool_use', id, name: tool.name, input: undefined });
    this.tools.delete(id);
    this.events.push({ type: 'tool_result', id, output: outputOf(event), isError: event.status === 'failed' });
  }
}

function outputOf({ content, rawOutput }: Extract<AcpRuntimeEvent, { type: 'tool_call' }>): string {
  const text = (content ?? []).flatMap((part) =>
    part.type === 'content' && part.content.type === 'text' ? [part.content.text] : part.type === 'diff' ? [part.path] : []);
  if (text.length > 0) return text.join('\n');
  return typeof rawOutput === 'string' ? rawOutput : rawOutput === undefined ? '' : JSON.stringify(rawOutput);
}

/** Agents that people already use on this computer, with the sign-in, models and settings they have there. */
export class AcpAdapter implements AgentAdapter {
  private readonly command: string;
  private readonly active = new Map<string, Turn>();
  private readonly models = new Map<string, string>();
  private runtime: Promise<AcpRuntime> | undefined;
  private closing = false;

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
    const turn = new Turn({ sessionId, cwd: options.cwd, model: options.model });
    this.active.set(sessionId, turn);
    void turn.settled.then(() => { if (this.active.get(sessionId) === turn) this.active.delete(sessionId); });
    let sent: { runtime: AcpRuntime; handle: AcpRuntimeHandle; turn: AcpRuntimeTurn } | undefined;
    turn.started = this.start(options, sessionId, resumed).then((started) => {
      if (started === undefined) return turn.fail('the session no longer exists', true);
      sent = started;
      void this.follow(turn, started.turn);
      if (turn.stopRequested) void started.turn.cancel();
    }).catch((error: unknown) => { if (!this.closing) turn.fail(errorMessage(error)); });
    return turn.handle(options.runId, {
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
  }

  async refreshPermissions(): Promise<void> { /* The mode is set before every turn, and each request reads the policy again. */ }

  async listModels(): Promise<ModelListing> {
    const { argv, env } = await this.launch();
    const found = await inspectAgentModels({ agentCommand: argv, cwd: this.options.stateDir, agentProcessEnv: env });
    const { id: provider, name: displayName } = this.agent;
    const models = found?.availableModels?.map(({ modelId, name }) => ({ id: modelId, name }))
      ?? found?.availableModelIds.map((id) => ({ id })) ?? [];
    return {
      providers: [{ id: provider, displayName, models }],
      ...(found?.currentModelId === undefined ? {} : { default: { provider, model: found.currentModelId } }),
    };
  }

  async selectModel(sessionId: string, { model }: AgentModelRoute): Promise<boolean> {
    if (this.models.get(sessionId) === model) return false;
    const runtime = await this.open();
    const handle = await runtime.findSession!({ sessionKey: sessionId, agent: this.agent.id });
    if (handle === undefined) return false;
    await runtime.setModel!({ handle, model });
    this.models.set(sessionId, model);
    return true;
  }

  async dispose(): Promise<void> {
    this.closing = true;
    await (await this.runtime?.catch(() => undefined))?.shutdown?.();
  }

  private async start(options: AgentRunOptions, sessionId: string, resumed: boolean) {
    const runtime = await this.open();
    if (resumed && await runtime.findSession!({ sessionKey: sessionId, agent: this.agent.id }) === undefined) return undefined;
    const handle = await runtime.ensureSession({ sessionKey: sessionId, agent: this.agent.id, mode: 'persistent', cwd: options.cwd! });
    const bypass = options.bypassPermissions?.() === true;
    await runtime.setMode!({ handle, mode: bypass ? this.agent.modes.bypass : this.agent.modes.ask });
    if (options.model !== undefined) await this.selectModel(sessionId, { provider: this.agent.id, model: options.model });
    const turn = runtime.startTurn({
      handle, text: options.prompt, attachments: await attachments(options.images), mode: 'prompt', requestId: randomUUID(),
      onPermissionRequest: (request, { signal }) => decide(options, sessionId, request, signal),
    });
    return { runtime, handle, turn };
  }

  private async follow(turn: Turn, { events, result }: AcpRuntimeTurn): Promise<void> {
    for await (const event of events) turn.accept(event);
    const end = await result;
    if (this.closing) return;
    turn.endText();
    if (end.status === 'failed') turn.fail(end.error.message);
    else turn.complete(turn.stopRequested ? 'interrupted' : 'normal');
  }

  private async launch(): Promise<{ argv: string[]; env: Record<string, string> }> {
    const entry = await installConnector(this.agent.connector, this.options.stateDir);
    return { argv: [process.execPath, entry], env: { ...agentEnvironment(), [this.agent.commandVariable]: this.command } };
  }

  private open(): Promise<AcpRuntime> {
    this.runtime ??= this.launch().then(({ argv, env }) => createAcpRuntime({
      cwd: this.options.stateDir,
      sessionStore: createFileSessionStore({ stateDir: join(this.options.stateDir, 'sessions') }),
      agentRegistry: { resolve: () => argv, list: () => [this.agent.id] },
      agentProcessEnv: env,
      agentProcessEnvBlock: Object.keys(process.env).filter((name) => name.startsWith('LARK_BOT_')),
      permissionMode: 'deny-all',
      mcpServers: ({ sessionKey }) => {
        const tools = this.options.mcp?.();
        return tools === undefined ? [] : [{
          type: 'http', name: TOOL_SERVER, url: `${tools.url}/${sessionKey}`,
          headers: [{ name: 'Authorization', value: `Bearer ${tools.token}` }],
        }];
      },
    })).catch((error: unknown) => {
      this.runtime = undefined;
      throw error;
    });
    return this.runtime;
  }
}

async function decide(
  options: AgentRunOptions, sessionId: string, { raw }: AcpPermissionRequest, signal: AbortSignal,
): Promise<AcpPermissionDecision> {
  if (options.bypassPermissions?.() === true) return { outcome: 'allow_once' };
  const { toolCall } = raw;
  const kind = toolCall.kind ?? undefined;
  // What it does comes from the agent; a call it does not classify is for a person to judge.
  const risk = kind === undefined || kind === 'other' ? undefined
    : toolRisk({ name: kind === 'execute' ? 'shell' : kind, arguments: toolCall.rawInput });
  const answer = await options.onApprovalRequest?.({
    id: randomUUID(), callId: toolCall.toolCallId, sessionId, toolName: toolCall.title ?? kind ?? 'tool', reason: undefined,
    toolInput: toolCall.rawInput, signal, options: raw.options as ApprovalOption[], ...(risk ? { risk } : {}),
  });
  return { outcome: answer?.outcome === 'allowed-once' ? 'allow_once' : answer?.outcome === 'cancelled' ? 'cancel' : 'reject_once' };
}

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp' };

function attachments(images: readonly string[] | undefined): Promise<Array<{ mediaType: string; data: string }>> {
  return Promise.all((images ?? []).map(async (path) => ({
    mediaType: IMAGE_TYPES[extname(path).toLowerCase()] ?? 'image/jpeg',
    data: (await readFile(path)).toString('base64'),
  })));
}
