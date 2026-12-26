import { AsyncLocalStorage } from 'node:async_hooks';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { admitEncodedImages, type EncodedImageAttachment } from '@deepseek-ai/dsh-attachment';
import { createUserMessage, type ContentBlock, type MessageId } from '@deepseek-ai/dsh-llm';
import {
  Config as OfficialConfig,
  HarnessSdkJsonRpcServer,
  type HarnessSdkJsonRpcServerOptions,
  type JsonRpcConfig,
} from '@deepseek-ai/dsh-sdk-jsonrpc-server';
import type {} from '@deepseek-ai/dsh-permission-presets';
import type {} from '@deepseek-ai/dsh-subagent';
import {
  JsonRpcLineTransport,
  type SdkPromptContentBlock,
  type SessionPromptParams,
  type SessionPromptResult,
  type SessionQueryParams,
  type SessionQueryResult,
} from '@deepseek-ai/dsh-sdk-protocol';
import type { McpEndpoint } from '../types.js';
import { answerApprovals } from './approval-answerer.js';
import { offerBridgeTools } from './bridge-tools.js';
import {
  LARK_ASSISTANT_STREAM,
  LARK_CONTEXT_USAGE,
  LARK_INTERRUPT,
  LARK_MODEL,
  LARK_MODELS,
  LARK_PAUSE_GOAL,
  LARK_PERMISSION,
  LARK_STEER,
  LARK_TOOLS,
  LARK_WITHDRAW,
  type LarkContextUsage,
  type LarkInterruptResult,
  type LarkModelResult,
  type LarkPauseGoalResult,
  type LarkSteerRequest,
  type LarkSteerResult,
  type LarkWithdrawResult,
} from './sdk-extension.js';
import { listModels } from './sdk-models.js';

export const name = 'sdk-jsonrpc-server';
export const inject = ['agents', 'systemPrompt', 'tools'];

/** dsh's own preset for no sandbox and no approval prompts. */
const FULL_ACCESS = 'danger-full-access';
export const Config: typeof OfficialConfig = OfficialConfig;

/** The part of dsh's goal service used here; its package is not a dependency of the bridge. */
interface Goals {
  get(agent: Agent): { id: string; revision: number; phase: string } | undefined;
  pause(agent: Agent, ref: { id: string; revision: number }): unknown;
}

/**
 * Official SDK stdio server plus the things an IM surface needs and the
 * official wire protocol does not carry yet: steering a running turn at its
 * next step boundary, cancelling one turn without killing the runtime,
 * switching one session's permissions or model, pausing its goal, live assistant-stream frames, and how full the context is.
 *
 * The `@deepseek-ai/dsh-*` imports are peer dependencies: dsh resolves them to
 * the copies it ships, so this server always matches the user's dsh version.
 */
export class LarkSdkJsonRpcServer extends HarnessSdkJsonRpcServer {
  private readonly stopListening: () => void;
  /** Sessions the user released from every permission check. */
  private readonly bypassed = new Set<string>();
  /** Parent session of every subagent seen; a finished one leaves dsh's agent list but can be called again. */
  private readonly parents = new Map<string, string>();
  /** Stopped conversations whose subagents still end; their results must not wake anything. */
  private readonly stopping = new Set<string>();
  private readonly querying = new AsyncLocalStorage<true>();

  constructor(
    private readonly larkContext: Context,
    transport: JsonRpcLineTransport,
    options: HarnessSdkJsonRpcServerOptions,
  ) {
    super(larkContext, transport, options);
    const stopStream = larkContext.on('agent/assistant-stream', ({ agent, frame }) => {
      transport.notify(LARK_ASSISTANT_STREAM, { sessionId: String(agent.session.id), frame });
    });
    const stopCreated = larkContext.on('agent/created', ({ agent, source }) => {
      if (source === 'resume') this.dropUnreadMessages(agent);
      const { parentSession } = agent.session.header;
      if (this.isSubagent(agent) && parentSession) this.parents.set(String(agent.session.id), String(parentSession));
      this.applyPermission(agent);
      return undefined;
    });
    const stopStatus = larkContext.on('agent/status', ({ agent, status }) => {
      if (status === 'running' && this.stopping.has(this.rootOf(String(agent.session.id)))) this.cancelWork(agent);
    });
    const stopEvents = larkContext.on('session/event', (session, event) => {
      if (event.type !== 'assistant/message' || event.data.usage === undefined) return;
      const contextWindow = session.requestContext()?.contextWindow;
      if (contextWindow === undefined) return;
      const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = event.data.usage;
      transport.notify(LARK_CONTEXT_USAGE, {
        sessionId: String(session.id), usedTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens, contextWindow,
      } satisfies LarkContextUsage);
    });
    this.stopListening = () => {
      stopStream();
      stopCreated();
      stopStatus();
      stopEvents();
    };
  }

  override async handleRequest(
    method: string,
    params: Record<string, unknown> | undefined,
  ): Promise<unknown> {
    if (method === LARK_STEER) return this.steer(params);
    if (method === LARK_WITHDRAW) return this.withdraw(params);
    if (method === LARK_INTERRUPT) return this.interrupt(params);
    if (method === LARK_PERMISSION) return this.setPermission(params);
    if (method === LARK_MODEL) return this.selectModel(params);
    if (method === LARK_MODELS) return listModels(this.larkContext);
    if (method === LARK_PAUSE_GOAL) return this.pauseGoal(params);
    if (method === LARK_TOOLS) return this.offerTools(params as unknown as McpEndpoint);
    return super.handleRequest(method, params);
  }

  override shutdown(): Promise<Record<string, never>> {
    this.stopListening();
    return super.shutdown();
  }

  /** The bot sends only commands this way; dsh would hand one it does not know to the model. */
  override query(params: SessionQueryParams): Promise<SessionQueryResult> {
    return this.querying.run(true, () => super.query(params));
  }

  override async prompt(params: SessionPromptParams): Promise<SessionPromptResult> {
    return this.querying.getStore() ? { messageId: '' } : super.prompt(params);
  }

  isBypassed(agent: Agent): boolean {
    return this.bypassed.has(this.rootOf(String(agent.session.id)));
  }

  private async offerTools(endpoint: McpEndpoint): Promise<Record<string, never>> {
    await offerBridgeTools(this.larkContext, endpoint);
    return {};
  }

  /**
   * Insert a user message before the next model step of the running turn. An
   * idle session is refused so the bridge starts an ordinary, fully rendered
   * run instead of an unowned turn, unless its run goes on because of subagents.
   */
  private async steer(params: Record<string, unknown> | undefined): Promise<LarkSteerResult> {
    const agent = this.agentFor(params);
    const { contentBlocks, wake } = params as unknown as LarkSteerRequest;
    const takes = (): boolean => agent?.status === 'running' || (wake && !this.stopping.has(String(params?.sessionId)));
    if (!agent || !takes()) return { accepted: false };
    const content = await this.durableContent(contentBlocks);
    // Image admission is asynchronous; the turn may have ended meanwhile.
    if (!takes()) return { accepted: false };
    const message = createUserMessage({ content, source: { kind: 'user' } });
    if (agent.status === 'running') agent.steer(message);
    else agent.followup(message);
    return { accepted: true, messageId: String(message.id) };
  }

  private withdraw(params: Record<string, unknown> | undefined): LarkWithdrawResult {
    return { withdrawn: this.agentFor(params)?.inbox.remove(String(params?.messageId) as MessageId) ?? false };
  }

  /** The bridge queued again whatever the previous process had not read. */
  private dropUnreadMessages(agent: Agent): void {
    for (const message of [...agent.inbox.nextStep, ...agent.inbox.nextTurn]) {
      if (message.source.kind === 'user') agent.inbox.remove(message.id);
    }
  }

  /** Subagents work for the conversation, so they stop with it. */
  private async interrupt(params: Record<string, unknown> | undefined): Promise<LarkInterruptResult> {
    const agent = this.agentFor(params);
    if (!agent) return { interrupted: false };
    const sessionId = String(agent.session.id);
    const interrupted = agent.status === 'running';
    this.stopping.add(sessionId);
    if (interrupted) this.cancelWork(agent);
    const subagents = this.larkContext.get('subagents');
    for (const { id } of await subagents?.listDescendants(agent.session.id) ?? []) subagents!.interrupt(id, { kind: 'user' });
    // It rejects with the failure of the turn, which is reported already.
    void this.wait({ sessionId }).catch(() => undefined).then(() => this.stopping.delete(sessionId));
    return { interrupted };
  }

  private cancelWork(agent: Agent): void {
    if (this.isSubagent(agent)) this.larkContext.get('subagents')?.interrupt(agent.session.id, { kind: 'user' });
    else agent.cancel({ kind: 'user' });
  }

  /** Takes effect at once for an open session and at creation for one not opened yet. */
  private setPermission(params: Record<string, unknown> | undefined): Record<string, never> {
    const sessionId = String(params?.sessionId);
    if (params?.bypass === true) this.bypassed.add(sessionId);
    else this.bypassed.delete(sessionId);
    for (const candidate of this.larkContext.agents.list()) {
      if (this.rootOf(String(candidate.session.id)) === sessionId) this.applyPermission(candidate);
    }
    return {};
  }

  private selectModel(params: Record<string, unknown> | undefined): LarkModelResult {
    const agent = this.agentFor(params);
    const provider = String(params?.provider);
    const served = this.larkContext.get('llm')?.listProviders().some(({ id }) => id === provider) ?? false;
    if (!agent || !served) return { selected: false };
    agent.model.select({ provider, model: String(params?.model) });
    return { selected: true };
  }

  private pauseGoal(params: Record<string, unknown> | undefined): LarkPauseGoalResult {
    const agent = this.agentFor(params);
    const goals = this.larkContext.get('goals') as Goals | undefined;
    const goal = agent && goals?.get(agent);
    if (goal?.phase !== 'active') return { paused: false };
    goals!.pause(agent!, { id: goal.id, revision: goal.revision });
    return { paused: true };
  }

  isSubagent(agent: Agent): boolean {
    return (agent.session.header.delegationDepth ?? 0) > 0;
  }

  private rootOf(sessionId: string): string {
    const parent = this.parents.get(sessionId);
    return parent === undefined ? sessionId : this.rootOf(parent);
  }

  private applyPermission(agent: Agent): void {
    const presets = this.larkContext.get('permissionPresets');
    if (!presets) return;
    const current = presets.current(agent.session);
    if (this.isBypassed(agent)) {
      // A subagent that dsh made stricter than usual, such as a read-only one, stays so.
      if (this.isSubagent(agent) && current !== presets.defaultPreset) return;
      if (current !== FULL_ACCESS) presets.set(agent.session, FULL_ACCESS);
    } else if (current === FULL_ACCESS) {
      presets.set(agent.session, presets.defaultPreset);
    }
  }

  private agentFor(params: Record<string, unknown> | undefined): Agent | undefined {
    const sessionId = params?.sessionId;
    if (typeof sessionId !== 'string') throw new TypeError('sessionId must be a string');
    return this.larkContext.agents.list().find((agent) => String(agent.session.id) === sessionId);
  }

  private async durableContent(blocks: SdkPromptContentBlock[]): Promise<ContentBlock[]> {
    const images = blocks.filter((block) => block.type === 'image' && 'data' in block) as Array<{
      data: string;
      mimeType: EncodedImageAttachment['mediaType'];
      name?: string;
    }>;
    if (images.length === 0) return blocks as ContentBlock[];
    const attachments = this.larkContext.get('attachments');
    if (attachments === undefined) throw new Error('this dsh profile has no attachment store');
    const refs = await admitEncodedImages(attachments, images.map((image) => ({
      mediaType: image.mimeType,
      data: image.data,
      ...(image.name === undefined ? {} : { name: image.name }),
    })));
    return blocks.map((block) => {
      const index = images.indexOf(block as never);
      return (index === -1 ? block : { type: 'image', attachment: refs[index] }) as ContentBlock;
    });
  }
}

/** Mirrors the official plugin entry, with the extended server class. */
export function apply(ctx: Context, config: JsonRpcConfig): void {
  const rootFiber = ctx[Context.root].fiber;
  const input = config.input ?? process.stdin;
  const output = config.output ?? process.stdout;
  const exit = config.exit ?? ((code: number) => process.exit(code));
  const transport = new JsonRpcLineTransport(input, output);
  answerApprovals(ctx, transport, {
    isBypassed: (agent) => server.isBypassed(agent),
    isSubagent: (agent) => server.isSubagent(agent),
  });
  const server: LarkSdkJsonRpcServer = new LarkSdkJsonRpcServer(ctx, transport, {
    maxTokensAsSuccess: config.maxTokensAsSuccess ?? false,
    startupWaitMs: config.startupWaitMs ?? 0,
  });
  ctx.provide('sdkSessionActivation', { ready: true });

  let exitTask: Promise<void> | undefined;
  const disposeAndExit = (): Promise<void> => {
    exitTask ??= (async () => {
      await Promise.allSettled([transport.flush()]);
      await Promise.allSettled([rootFiber.dispose()]);
      exit(0);
    })();
    return exitTask;
  };

  transport.onRequest(async (method, params) => {
    if (method === 'initialize' || method === LARK_MODELS) await ctx.get('loader')?.await();
    const result = await server.handleRequest(method, params);
    if (method === 'shutdown') setImmediate(() => void disposeAndExit());
    return result;
  });
  ctx.effect(() => {
    transport.start();
    return async () => {
      await server.shutdown();
      transport.close();
    };
  }, 'jsonrpc.serve');
}
