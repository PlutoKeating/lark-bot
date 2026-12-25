import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { log } from '../../core/logger.js';
import { EventChannel } from '../event-channel.js';
import type {
  AgentAdapter,
  AgentAvailability,
  AgentEvent,
  AgentModelRoute,
  AgentProvider,
  AgentRun,
  AgentRunOptions,
  FollowUpRun,
  NativeCommandResult,
  SteerInput,
  SteerReceipt,
} from '../types.js';
import { OpenCodeClient, OpenCodeError, type OpenCodeEvent } from './client.js';
import { OpenCodeServices } from './services.js';
import { FREE_ACTIONS, startServer, type McpEndpoint, type OpenCodeServer } from './server.js';
import { EventTranslator, formAnswer, formQuestions, type Form } from './translate.js';

export interface OpenCodeAdapterOptions {
  /** The `opencode` executable; found on PATH by default. */
  command?: string;
  /** Directory for questions that belong to no project, such as which models there are. */
  stateDir: string;
  stopGraceMs?: number;
  /** Read when the server starts, once the bridge's tool endpoint is up. */
  mcp?: () => McpEndpoint | undefined;
}

interface Rule {
  action: string;
  resource: string;
  effect: 'allow' | 'deny' | 'ask';
}

/** The last matching rule decides. */
const ASK_FIRST: readonly Rule[] = [
  { action: '*', resource: '*', effect: 'ask' },
  ...FREE_ACTIONS.map((action): Rule => ({ action, resource: '*', effect: 'allow' })),
];

/** What a configuration allows may be used, but whether to ask first is decided in the chat. */
function withoutApproval(rule: Rule): readonly Rule[] {
  if (rule.effect !== 'allow' || FREE_ACTIONS.includes(rule.action)) return [rule];
  if (rule.action === '*') return ASK_FIRST.map((first) => ({ ...first, resource: rule.resource }));
  return [{ ...rule, effect: 'ask' }];
}

/** Whoever sets this wants no limits at all, the agent's own included. */
const ASK_NEVER: readonly Rule[] = [{ action: '*', resource: '*', effect: 'allow' }];

const LOAD_TIMEOUT_MS = 60_000;
const SERVER_LOST = 'OpenCode stopped unexpectedly';
const RECONNECT_DELAY_MS = 250;
const DEFAULT_STOP_GRACE_MS = 5_000;
/** A subagent that ends wakes the session it works for; this long without that means nothing follows. */
const WAKE_MS = 500;

const EXECUTION_ENDS = new Set([
  'session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted',
]);

interface SessionInfo {
  id: string;
  agent?: string;
  model?: { id: string; providerID: string };
}

interface ModelInfo {
  id: string;
  name: string;
  providerID: string;
  enabled: boolean;
  status: string;
  capabilities: { tools: boolean };
  limit: { context: number };
  time: { released: number };
}

interface Tokens {
  input: number;
  output: number;
  cache: { read: number; write: number };
}

interface StoredMessage {
  type: string;
  content?: Array<{ type: string; text?: string }>;
  error?: { message: string };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function locationQuery(cwd: string): string {
  return `location[directory]=${encodeURIComponent(cwd)}`;
}

function attachments(images: readonly string[] | undefined): { files?: Array<{ uri: string; name: string }> } {
  return images?.length ? { files: images.map((path) => ({ uri: pathToFileURL(path).href, name: basename(path) })) } : {};
}

interface PendingSteer {
  text: string;
  settle(outcome: 'inserted' | 'dropped'): void;
}

/** One contiguous busy interval of a session and its subagents, shown to the user as one run. */
class Activity {
  readonly events = new EventChannel<AgentEvent>();
  readonly settled: Promise<void>;
  stopRequested = false;
  /** Resolves once the prompt reached the server; steering and stopping wait for it. */
  started: Promise<unknown> = Promise.resolve();
  private readonly translator = new EventTranslator();
  private readonly steers = new Map<string, PendingSteer>();
  private readonly delivered = new Set<string>();
  /** Until the prompt is delivered, the session may still be finishing something older. */
  private awaiting: string | undefined;
  /** Whether the session itself works; its subagents may go on after its turn. */
  private inTurn = true;
  private lastEnd: OpenCodeEvent | undefined;
  private readonly subagents = new Set<string>();
  /** A subagent ended during this turn, so its result may still wake the session. */
  private resultDue = false;
  private wake: NodeJS.Timeout | undefined;
  private ended = false;
  private resolveSettled!: () => void;

  constructor(readonly session: Session, readonly prompted: boolean) {
    this.settled = new Promise((resolve) => { this.resolveSettled = resolve; });
    this.events.push({ type: 'system', sessionId: session.id, cwd: session.options.cwd, model: session.model?.model });
  }

  get active(): boolean {
    return !this.ended;
  }

  /** The prompt now waits in the session's inbox under this id. */
  sent(inboxId: string): void {
    if (!this.delivered.has(inboxId)) this.awaiting = inboxId;
  }

  accept(event: OpenCodeEvent): void {
    if (event.type === 'session.inbox.delivered') return this.deliver(String(event.data.inboxID));
    if (event.type === 'session.execution.started') {
      this.inTurn = true;
      return;
    }
    if (EXECUTION_ENDS.has(event.type)) {
      // What ended was older than this run's prompt.
      if (this.prompted && !this.stopRequested && (this.awaiting !== undefined || this.delivered.size === 0) && event.type !== 'session.execution.failed') return;
      this.inTurn = false;
      this.lastEnd = event;
      return this.resultDue ? this.awaitWake() : this.finishWhenQuiet();
    }
    for (const translated of this.translator.translate(event)) this.events.push(translated);
  }

  /** Sessions of the subagents that are working. */
  get working(): readonly string[] {
    return [...this.subagents];
  }

  subagentStarted(id: string): void {
    this.subagents.add(id);
  }

  subagentEnded(id: string): void {
    if (!this.subagents.delete(id)) return;
    if (this.inTurn) this.resultDue = true;
    else this.awaitWake();
  }

  /** Learn what happened while no events arrived. `end` is how the session's turn ended, if it is idle. */
  catchUp(waiting: ReadonlySet<string>, subagents: readonly string[], end: OpenCodeEvent | undefined, said: string): void {
    for (const id of [this.awaiting, ...this.steers.keys()]) if (id !== undefined && !waiting.has(id)) this.deliver(id);
    for (const id of subagents) this.subagentStarted(id);
    for (const id of this.working) if (!subagents.includes(id)) this.subagentEnded(id);
    if (end === undefined) this.inTurn = true;
    else if (this.inTurn && this.awaiting === undefined) {
      if (said) this.events.push({ type: 'final_text', content: said });
      this.accept(end);
    }
  }

  addSteer(inboxId: string, text: string): SteerReceipt {
    let settle!: PendingSteer['settle'];
    const settled = new Promise<'inserted' | 'dropped'>((resolve) => { settle = resolve; });
    if (this.delivered.has(inboxId)) {
      this.events.push({ type: 'steered', text });
      settle('inserted');
    } else if (this.ended) {
      void this.session.withdraw(inboxId).then(settle);
    } else {
      this.steers.set(inboxId, { text, settle });
    }
    return { settled };
  }

  complete(terminationReason: 'normal' | 'interrupted'): void {
    this.end({ type: 'done', sessionId: this.session.id, terminationReason });
  }

  fail(message: string, resumeRejected = false): void {
    if (this.stopRequested) return this.complete('interrupted');
    this.end({ type: 'error', message, terminationReason: 'failed', ...(resumeRejected ? { resumeRejected: true } : {}) });
  }

  private awaitWake(): void {
    this.resultDue = false;
    clearTimeout(this.wake);
    this.wake = setTimeout(() => {
      this.wake = undefined;
      this.finishWhenQuiet();
    }, WAKE_MS);
  }

  private finishWhenQuiet(): void {
    if (this.wake !== undefined || this.inTurn || this.subagents.size > 0 || this.lastEnd === undefined) return;
    const { type, data } = this.lastEnd;
    if (this.stopRequested || type === 'session.execution.interrupted') this.complete('interrupted');
    else if (type === 'session.execution.failed') this.fail((data.error as { message: string }).message);
    else this.complete('normal');
  }

  private deliver(inboxId: string): void {
    this.delivered.add(inboxId);
    if (this.awaiting === inboxId) this.awaiting = undefined;
    const steer = this.steers.get(inboxId);
    if (steer === undefined) return;
    this.steers.delete(inboxId);
    this.events.push({ type: 'steered', text: steer.text });
    steer.settle('inserted');
  }

  private end(event: AgentEvent): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.wake);
    this.events.push(event);
    this.events.close();
    for (const [inboxId, steer] of this.steers) void this.session.withdraw(inboxId).then(steer.settle);
    this.steers.clear();
    this.resolveSettled();
  }
}

/** A session the bridge opened on the running server. */
class Session {
  activity: Activity | undefined;
  model: AgentModelRoute | undefined;
  private opening: Promise<void> | undefined;
  /** The user's own OpenCode rules, from the first one that limits anything. */
  private restrictions: readonly Rule[] = [];

  constructor(
    readonly id: string,
    private readonly api: OpenCodeClient['request'],
    /** Prepares a stored session and the subagents it already has. */
    private readonly adopt: (id: string) => Promise<void>,
    /** The latest run; turns the agent starts by itself reuse its handlers. */
    public options: AgentRunOptions,
  ) {}

  /** A command and a message can need the same session at once; it is opened only one time. */
  open(fresh: boolean): Promise<void> {
    this.opening ??= this.load(fresh).catch((error: unknown) => {
      this.opening = undefined;
      throw error;
    });
    return this.opening;
  }

  private async load(fresh: boolean): Promise<void> {
    const info = fresh
      ? await this.api<SessionInfo>('POST', '/api/session', {
          id: this.id,
          location: { directory: this.options.cwd },
        })
      : await this.api<SessionInfo>('GET', this.path);
    const agents = await this.api<Array<{ id: string; permissions: Rule[] }>>('GET', `/api/agent?${locationQuery(this.options.cwd!)}`);
    const agent = agents.find(({ id }) => id === info.agent) ?? agents[0];
    const rules = agent?.permissions ?? [];
    const first = rules.findIndex(({ effect }) => effect !== 'allow');
    this.restrictions = first < 0 ? [] : rules.slice(first).flatMap(withoutApproval);
    await this.adopt(this.id);
    this.model = info.model && { provider: info.model.providerID, model: info.model.id };
  }

  /** Bring the session to what the next turn needs. */
  async prepare(): Promise<void> {
    await this.applyPermissions();
    const { provider, model } = this.options;
    if (provider !== undefined && model !== undefined) await this.selectModel({ provider, model });
  }

  get path(): string {
    return `/api/session/${this.id}`;
  }

  track(activity: Activity): void {
    this.activity = activity;
    void activity.settled.then(() => {
      if (this.activity === activity) this.activity = undefined;
    });
  }

  rules(): readonly Rule[] {
    return this.options.bypassPermissions?.() === true ? ASK_NEVER : [...ASK_FIRST, ...this.restrictions];
  }

  async applyPermissions(): Promise<void> {
    await this.api('PATCH', this.path, { permissions: this.rules() });
  }

  async selectModel(route: AgentModelRoute): Promise<boolean> {
    if (this.model?.provider === route.provider && this.model.model === route.model) return false;
    await this.api('POST', `${this.path}/model`, { model: { providerID: route.provider, id: route.model } });
    this.model = route;
    return true;
  }

  async prompt(text: string, images: readonly string[] | undefined, delivery: 'queue' | 'steer'): Promise<string> {
    const { id } = await this.api<{ id: string }>('POST', `${this.path}/prompt`, {
      text, delivery, ...attachments(images),
    });
    return id;
  }

  /** Take back a message, unless the model has read it: then it is part of the conversation. */
  async withdraw(inboxId: string): Promise<'inserted' | 'dropped'> {
    try {
      await this.api('DELETE', `${this.path}/inbox/${inboxId}`);
      await this.api('GET', `${this.path}/message/${inboxId}`);
      return 'inserted';
    } catch (error) {
      if (!(error instanceof OpenCodeError && error.status === 404)) log.warn('opencode', 'withdraw-failed', { error: errorMessage(error) });
      return 'dropped';
    }
  }

  async interrupt(id = this.id): Promise<void> {
    await this.api('POST', `/api/session/${id}/interrupt`)
      .catch((error: unknown) => log.warn('opencode', 'interrupt-failed', { error: errorMessage(error) }));
  }
}

/** The agent has no use for the settings of the bot, and its commands could print them. */
function agentEnvironment(): Record<string, string> {
  return Object.fromEntries(Object.entries(process.env)
    .filter((entry): entry is [string, string] => entry[1] !== undefined && !entry[0].startsWith('LARK_BOT_')));
}

interface Connection {
  server: OpenCodeServer;
  client: OpenCodeClient;
}

/** OpenCode V2, and what is built on it such as Ultra Code: one `opencode serve` for every project. */
export class OpenCodeAdapter implements AgentAdapter {
  readonly id = 'opencode';
  readonly displayName = 'OpenCode';
  readonly resumeCapable = true;
  readonly services: OpenCodeServices;

  private readonly command: string;
  private readonly environment = agentEnvironment();
  private readonly sessions = new Map<string, Session>();
  private readonly parents = new Map<string, string>();
  /** Requests a person is looking at, so that a reconnect does not ask twice. */
  private readonly asking = new Map<string, AbortController>();
  private readonly followUpListeners = new Set<(followUp: FollowUpRun) => void>();
  private readonly watchers = new Set<(event: OpenCodeEvent | undefined) => void>();
  /** Directories the running server has loaded, also those it opened by itself: it says so only once. */
  private readonly announced = new Set<string>();
  private readonly loaded = new Map<string, Promise<void>>();
  private readonly contextWindows = new Map<string, number>();
  private readonly closing = new AbortController();
  private connection: Promise<Connection> | undefined;

  constructor(private readonly options: OpenCodeAdapterOptions) {
    this.command = options.command ?? 'opencode';
    this.services = new OpenCodeServices({
      request: this.api,
      location: () => this.location(options.stateDir),
      providers: () => this.listProviders(),
      directory: options.stateDir,
      keyInUse: () => this.next(({ type }) => type === 'credential.switched'),
      turnEnded: async (sessionId) => {
        const event = await this.next(({ type, data }) => data.sessionID === sessionId && EXECUTION_ENDS.has(type));
        if (event === undefined) return { type: 'lost', message: SERVER_LOST };
        return event.data.error as { type: string; message: string } | undefined;
      },
    });
  }

  newSessionId(): string {
    return `ses_${randomUUID().replaceAll('-', '')}`;
  }

  toolCallSession(meta: Record<string, unknown>): string | undefined {
    const session = meta['ai.opencode/sessionID'];
    return typeof session === 'string' ? this.rootSessionId(session) : undefined;
  }

  async isAvailable(): Promise<boolean> {
    return (await this.checkAvailability()).ok;
  }

  async checkAvailability(): Promise<AgentAvailability> {
    try {
      const { stdout } = await promisify(execFile)(this.command, ['--version'], { timeout: 15_000 });
      return { ok: true, error: undefined, version: stdout.trim() };
    } catch (error) {
      return { ok: false, error: errorMessage(error), version: undefined };
    }
  }

  async listProviders(): Promise<AgentProvider[]> {
    const where = await this.location(this.options.stateDir);
    const [providers, models] = await Promise.all([
      this.api<Array<{ id: string; name: string }>>('GET', `/api/provider?${where}`),
      this.models(where),
    ]);
    return providers.map(({ id, name }) => ({
      id,
      name,
      models: models
        // Without tools a model cannot work on code.
        .filter((model) => model.providerID === id && model.enabled && model.capabilities.tools && model.status !== 'deprecated')
        .sort((a, b) => b.time.released - a.time.released)
        .map((model) => ({ id: model.id, name: model.name })),
    })).filter(({ models: offered }) => offered.length > 0);
  }

  async defaultModel(): Promise<AgentModelRoute | undefined> {
    const where = await this.location(this.options.stateDir);
    const model = await this.api<{ id: string; providerID: string } | null>('GET', `/api/model/default?${where}`);
    return model ? { provider: model.providerID, model: model.id } : undefined;
  }

  run(options: AgentRunOptions): AgentRun {
    // Two prompts can race for one persisted session; the second gets its own.
    const resumed = options.sessionId !== undefined && this.canResume({ sessionId: options.sessionId })
      ? options.sessionId
      : undefined;
    const session = this.sessionFor(resumed ?? this.newSessionId(), options);
    const activity = new Activity(session, true);
    session.track(activity);
    activity.started = this.start(activity, options, resumed === undefined)
      .catch((error: unknown) => this.failed(activity, error));
    return this.handleFor(options.runId, activity);
  }

  canResume({ sessionId }: { sessionId: string }): boolean {
    return this.sessions.get(sessionId)?.activity === undefined;
  }

  onFollowUp(listener: (followUp: FollowUpRun) => void): () => void {
    this.followUpListeners.add(listener);
    return () => this.followUpListeners.delete(listener);
  }

  /** The conversation a subagent works for; a conversation's own id otherwise. */
  rootSessionId(sessionId: string): string {
    const parent = this.parents.get(sessionId);
    return parent === undefined ? sessionId : this.rootSessionId(parent);
  }

  async refreshPermissions(): Promise<void> {
    await Promise.all([...this.sessions.values()].map((session) => session.applyPermissions()));
  }

  async selectModel(sessionId: string, route: AgentModelRoute): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (session === undefined || !await session.selectModel(route)) return false;
    session.activity?.events.push({ type: 'model', ...route });
    return true;
  }

  async nativeCommand(
    options: AgentRunOptions & { sessionId: string },
    line: string,
    fresh: boolean,
  ): Promise<NativeCommandResult> {
    const session = this.sessionFor(options.sessionId, options);
    await this.location(options.cwd!);
    await session.open(fresh);
    await session.prepare();
    const [name = '', ...words] = line.slice(1).split(' ');
    const text = words.join(' ');
    if (name === 'compact') return this.compact(session);
    const commands = await this.api<Array<{ name: string }>>('GET', `/api/command?${locationQuery(options.cwd!)}`);
    if (!commands.some((command) => command.name === name)) {
      return { kind: 'error', text: `${this.displayName} has no /${name} command` };
    }
    await this.api('POST', `${session.path}/command`, { name, text });
    return { kind: 'success', text: '' };
  }

  async dispose(): Promise<void> {
    this.closing.abort();
    const connection = await this.connection?.catch(() => undefined);
    await connection?.server.stop();
  }

  private readonly api: OpenCodeClient['request'] = async (method, path, body) =>
    (await this.connect()).client.request(method, path, body);

  private sessionFor(id: string, options: AgentRunOptions): Session {
    const existing = this.sessions.get(id);
    if (existing) {
      existing.options = options;
      return existing;
    }
    const session = new Session(id, this.api, (stored) => this.adopt(stored), options);
    this.sessions.set(id, session);
    return session;
  }

  private async start(activity: Activity, options: AgentRunOptions, fresh: boolean): Promise<void> {
    const { session } = activity;
    await this.location(options.cwd!);
    try {
      await session.open(fresh);
    } catch (error) {
      this.sessions.delete(session.id);
      return this.failed(activity, error, error instanceof OpenCodeError && !fresh);
    }
    await session.prepare();
    if (activity.stopRequested) return activity.complete('interrupted');
    activity.sent(await session.prompt(options.prompt, options.images, 'queue'));
  }

  /** Tasks the bot itself cuts short stay unfinished in its records, so that they can be continued. */
  private failed(activity: Activity, error: unknown, resumeRejected = false): void {
    if (!this.closing.signal.aborted) activity.fail(errorMessage(error), resumeRejected);
  }

  private async compact(session: Session): Promise<NativeCommandResult> {
    const ended = this.next((event) => event.data.sessionID === session.id &&
      (event.type === 'session.compaction.ended' || event.type === 'session.compaction.failed'));
    await this.api('POST', `${session.path}/compact`, {});
    const event = await ended;
    if (event?.type === 'session.compaction.ended') return { kind: 'success', text: '' };
    return { kind: 'error', text: event === undefined ? SERVER_LOST : (event.data.error as { message: string }).message };
  }

  private handleFor(runId: string, activity: Activity): AgentRun {
    return {
      runId,
      events: activity.events,
      steer: (input) => this.steer(activity, input),
      stop: () => this.stop(activity),
      waitForExit: (timeoutMs) => settledWithin(activity, timeoutMs),
    };
  }

  private async steer(activity: Activity, input: SteerInput): Promise<SteerReceipt | undefined> {
    await activity.started;
    if (!activity.active || activity.stopRequested) return undefined;
    return activity.addSteer(await activity.session.prompt(input.prompt, input.images, 'steer'), input.display);
  }

  private async stop(activity: Activity): Promise<void> {
    if (!activity.active) return;
    activity.stopRequested = true;
    await activity.started;
    if (!activity.active) return;
    await Promise.all([activity.session.id, ...activity.working].map((id) => activity.session.interrupt(id)));
    if (!await settledWithin(activity, this.options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS)) activity.complete('interrupted');
  }

  private connect(): Promise<Connection> {
    this.connection ??= this.launch().catch((error: unknown) => {
      this.connection = undefined;
      throw error;
    });
    return this.connection;
  }

  private async launch(): Promise<Connection> {
    this.closing.signal.throwIfAborted();
    await mkdir(this.options.stateDir, { recursive: true });
    const server = await startServer({ command: this.command, env: this.environment, mcp: this.options.mcp?.() });
    const client = new OpenCodeClient(server.url, server.password);
    const ended = new AbortController();
    void server.exited.then(() => {
      ended.abort();
      this.connection = undefined;
      const sessions = [...this.sessions.values()];
      this.sessions.clear();
      this.announced.clear();
      this.loaded.clear();
      this.releaseWatchers();
      for (const { activity } of sessions) if (activity) this.failed(activity, SERVER_LOST);
      for (const asking of this.asking.values()) asking.abort();
    });
    await new Promise<void>((ready) => { void this.listen(client, AbortSignal.any([ended.signal, this.closing.signal]), ready); });
    return { server, client };
  }

  /** Follow the event stream for as long as the server lives. */
  private async listen(client: OpenCodeClient, gone: AbortSignal, ready: () => void): Promise<void> {
    let connected = false;
    while (!gone.aborted) {
      try {
        for await (const event of client.events(gone)) {
          if (event.type !== 'server.connected') this.dispatch(event);
          else if (connected) await this.catchUp(client);
          else {
            connected = true;
            ready();
          }
        }
      } catch (error) {
        if (!gone.aborted) log.warn('opencode', 'event-stream-lost', { error: errorMessage(error) });
      }
      await new Promise((resolve) => { setTimeout(resolve, RECONNECT_DELAY_MS); });
    }
    ready();
  }

  /** The stream does not repeat what happened while it was away. */
  private async catchUp(client: OpenCodeClient): Promise<void> {
    this.releaseWatchers();
    for (const { id, path, activity } of [...this.sessions.values()]) {
      if (activity === undefined) continue;
      await activity.started;
      const subagents = await this.subagentsOf(client, id);
      for (const session of [id, ...subagents]) {
        const [permissions, forms] = await Promise.all([
          client.request<Array<Record<string, unknown>>>('GET', `/api/session/${session}/permission`),
          client.request<Form[]>('GET', `/api/session/${session}/form`),
        ]);
        for (const data of permissions) this.dispatch({ type: 'permission.asked', data });
        for (const form of forms) this.dispatch({ type: 'form.created', data: { form } });
      }
      const inbox = await client.request<Array<{ id: string }>>('GET', `${path}/inbox`);
      const [running, messages] = await Promise.all([
        client.request<Record<string, unknown>>('GET', '/api/session/active'),
        client.request<StoredMessage[]>('GET', `${path}/message?limit=20&order=desc`),
      ]);
      const last = messages.find((message) => message.type === 'assistant');
      const end: OpenCodeEvent | undefined = id in running ? undefined : last?.error
        ? { type: 'session.execution.failed', data: { error: last.error } }
        : { type: 'session.execution.succeeded', data: {} };
      activity.catchUp(
        new Set(inbox.map((item) => item.id)),
        subagents.filter((subagent) => subagent in running),
        end,
        (last?.content ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('\n\n'),
      );
    }
  }

  /** A subagent can be continued long after it was created, also after a restart of the bot. */
  private async adopt(id: string): Promise<void> {
    const { client } = await this.connect();
    await Promise.all([id, ...await this.subagentsOf(client, id)].map((session) => this.setEnvironment(session)));
  }

  /** Commands of the agent do not get to see the password of its server. Subagents do not inherit this. */
  private setEnvironment(id: string): Promise<void> {
    return this.api('PUT', `/api/session/${id}/environment`, { variables: this.environment });
  }

  private async subagentsOf(client: OpenCodeClient, id: string): Promise<string[]> {
    const children = await client.request<SessionInfo[]>('GET', `/api/session?parentID=${id}&limit=1000`);
    for (const child of children) this.parents.set(child.id, id);
    return (await Promise.all(children.map(async (child) => [child.id, ...await this.subagentsOf(client, child.id)]))).flat();
  }

  private dispatch(event: OpenCodeEvent): void {
    // The last of the events that tell what a directory has to offer.
    if (event.type === 'plugin.updated' && event.location) this.announced.add(event.location.directory);
    for (const watcher of this.watchers) watcher(event);
    const { type, data } = event;
    if (type === 'session.created' && typeof data.parentID === 'string') {
      const id = String(data.sessionID);
      this.parents.set(id, data.parentID);
      if (this.sessions.has(this.rootSessionId(id))) {
        this.setEnvironment(id)
          .catch((error: unknown) => log.warn('opencode', 'environment-failed', { error: errorMessage(error) }));
      }
      return;
    }
    if (type === 'permission.replied' || type === 'form.replied' || type === 'form.cancelled') {
      this.asking.get(String(type === 'permission.replied' ? data.requestID : data.id))?.abort();
      return;
    }
    const form = type === 'form.created' ? data.form as Form : undefined;
    const source = form?.sessionID ?? data.sessionID;
    if (typeof source !== 'string') return;
    const session = this.sessions.get(this.rootSessionId(source));
    if (session === undefined) return;
    if (type === 'permission.asked') return void this.askPermission(session, data);
    if (form !== undefined) return void this.askForm(session, form);
    // Waking a session and starting a subagent both happen after a stop as well.
    if (type === 'session.execution.started' && session.activity?.stopRequested) void session.interrupt(source);
    if (source !== session.id) {
      const { activity } = session;
      if (type === 'session.execution.started') activity?.subagentStarted(source);
      if (EXECUTION_ENDS.has(type)) activity?.subagentEnded(source);
      activity?.events.push({ type: 'activity' });
      return;
    }
    if (type === 'session.model.selected') {
      const model = data.model as { id: string; providerID: string };
      session.model = { provider: model.providerID, model: model.id };
      return;
    }
    if (type === 'session.execution.started' && session.activity === undefined) this.followUp(session);
    session.activity?.accept(event);
    if (type === 'session.step.ended') this.reportContext(session, data.tokens as Tokens);
  }

  private reportContext(session: Session, { input, output, cache }: Tokens): void {
    const contextWindow = session.model && this.contextWindows.get(`${session.model.provider}/${session.model.model}`);
    if (!contextWindow) return;
    session.activity?.events.push({ type: 'context_usage', usedTokens: input + output + cache.read + cache.write, contextWindow });
  }

  /** The agent started a turn by itself, for example the next round of a goal. */
  private followUp(session: Session): void {
    const activity = new Activity(session, false);
    session.track(activity);
    const { runtimeKey, cwd, provider, model } = session.options;
    for (const listener of this.followUpListeners) {
      listener({
        runtimeKey: runtimeKey!,
        sessionId: session.id,
        cwd: cwd!,
        provider: session.model?.provider ?? provider!,
        model: session.model?.model ?? model!,
        run: this.handleFor(randomUUID(), activity),
      });
    }
  }

  private async askPermission(session: Session, data: Record<string, unknown>): Promise<void> {
    const id = String(data.id);
    await this.ask(id, async () => {
      const source = data.source as { id: string } | undefined;
      const metadata = data.metadata as { input?: unknown } | undefined;
      const outcome = session.options.bypassPermissions?.() === true ? 'allowed-once' : await session.options.onApprovalRequest?.({
        id,
        ...(source === undefined ? {} : { callId: source.id }),
        sessionId: session.id,
        toolName: String(data.action),
        reason: typeof data.message === 'string' ? data.message : undefined,
        toolInput: metadata?.input ?? (data.resources as string[]).join('\n'),
        options: [
          { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        ],
      });
      await this.api('POST', `/api/session/${String(data.sessionID)}/permission/${id}/reply`, {
        decision: outcome === 'allowed-once' ? 'once' : 'reject',
      });
    });
  }

  private async askForm(session: Session, form: Form): Promise<void> {
    await this.ask(form.id, async (signal) => {
      const path = `/api/session/${form.sessionID}/form/${form.id}`;
      for (;;) {
        const answers = await session.options.onUserQuestion?.({
          requestId: form.id,
          sessionId: session.id,
          questions: formQuestions(form),
          signal,
        });
        if (signal.aborted) return;
        if (answers === undefined) return void await this.api('DELETE', path);
        try {
          return void await this.api('POST', `${path}/reply`, { answer: formAnswer(form, answers) });
        } catch (error) {
          // An answer that does not fit, such as a word for a number, is asked for again.
          if (!(error instanceof OpenCodeError && error.status === 400)) throw error;
        }
      }
    });
  }

  /** Put one request to a person, once; it is withdrawn when it is settled elsewhere. */
  private async ask(id: string, answer: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.asking.has(id)) return;
    const controller = new AbortController();
    this.asking.set(id, controller);
    try {
      await answer(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) log.warn('opencode', 'answer-failed', { error: errorMessage(error) });
    } finally {
      this.asking.delete(id);
    }
  }

  /** The next event that matches; undefined when the server or its event stream is lost before. */
  private next(matches: (event: OpenCodeEvent) => boolean): Promise<OpenCodeEvent | undefined> {
    return new Promise((resolve) => {
      const watcher = (event: OpenCodeEvent | undefined): void => {
        if (event !== undefined && !matches(event)) return;
        this.watchers.delete(watcher);
        resolve(event);
      };
      this.watchers.add(watcher);
    });
  }

  private releaseWatchers(): void {
    for (const watcher of this.watchers) watcher(undefined);
  }

  private async models(where: string): Promise<ModelInfo[]> {
    const models = await this.api<ModelInfo[]>('GET', `/api/model?${where}`);
    for (const { providerID, id, limit } of models) this.contextWindows.set(`${providerID}/${id}`, limit.context);
    return models;
  }

  /**
   * The query for a directory once OpenCode has loaded it. Its first use only starts that; until it is done
   * OpenCode offers its own free models and knows neither the user's providers nor their rules.
   */
  private async location(directory: string): Promise<string> {
    await this.connect();
    const where = locationQuery(directory);
    const load = async (): Promise<void> => {
      const loaded = this.announced.has(directory) ? undefined : this.next(() => this.announced.has(directory));
      await this.api('GET', `/api/model?${where}`);
      const late = new Promise((_, reject) => {
        setTimeout(() => reject(new Error(`OpenCode did not finish loading ${directory}`)), LOAD_TIMEOUT_MS).unref();
      });
      await Promise.race([loaded, late]);
      await this.models(where);
    };
    const loading = this.loaded.get(directory) ?? load();
    this.loaded.set(directory, loading);
    try {
      await loading;
    } catch (error) {
      this.loaded.delete(directory);
      throw error;
    }
    return where;
  }
}

function settledWithin(activity: Activity, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    void activity.settled.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}
