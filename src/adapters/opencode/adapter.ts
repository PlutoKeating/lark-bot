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
import { startServer, type McpEndpoint, type OpenCodeServer } from './server.js';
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

/** The last matching rule decides. The bridge checks its own `lark_*` tools itself. */
const ASK_FIRST: readonly Rule[] = [
  { action: '*', resource: '*', effect: 'ask' },
  ...['read', 'glob', 'grep', 'list', 'question', 'todowrite', 'skill', 'subagent', 'websearch', 'webfetch', 'lark_*']
    .map((action): Rule => ({ action, resource: '*', effect: 'allow' })),
];
const ASK_NEVER: readonly Rule[] = [{ action: '*', resource: '*', effect: 'allow' }];

const MODELS_READY_TIMEOUT_MS = 10_000;
const RECONNECT_DELAY_MS = 250;
const DEFAULT_STOP_GRACE_MS = 5_000;

const EXECUTION_ENDS = new Set([
  'session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted',
]);

interface SessionInfo {
  id: string;
  model?: { id: string; providerID: string };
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

/** One contiguous busy interval of a session, shown to the user as one run. */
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
    if (EXECUTION_ENDS.has(event.type)) {
      // What ended was older than this run's prompt.
      if (this.prompted && !this.stopRequested && (this.awaiting !== undefined || this.delivered.size === 0) && event.type !== 'session.execution.failed') return;
      return this.finish(event);
    }
    for (const translated of this.translator.translate(event)) this.events.push(translated);
  }

  addSteer(inboxId: string, text: string): SteerReceipt {
    let settle!: PendingSteer['settle'];
    const settled = new Promise<'inserted' | 'dropped'>((resolve) => { settle = resolve; });
    if (this.delivered.has(inboxId)) {
      this.events.push({ type: 'steered', text });
      settle('inserted');
    } else if (this.ended) {
      void this.session.withdraw(inboxId).then(() => settle('dropped'));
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

  private finish({ type, data }: OpenCodeEvent): void {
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
    this.events.push(event);
    this.events.close();
    for (const [inboxId, steer] of this.steers) void this.session.withdraw(inboxId).then(() => steer.settle('dropped'));
    this.steers.clear();
    this.resolveSettled();
  }
}

/** A session the bridge opened on the running server. */
class Session {
  activity: Activity | undefined;
  model: AgentModelRoute | undefined;
  private opening: Promise<void> | undefined;

  constructor(
    readonly id: string,
    private readonly api: OpenCodeClient['request'],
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
          permissions: this.rules(),
        })
      : await this.api<SessionInfo>('GET', this.path);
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
    return this.options.bypassPermissions?.() === true ? ASK_NEVER : ASK_FIRST;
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

  /** Take back a message the model has not read yet. */
  async withdraw(inboxId: string): Promise<void> {
    await this.api('DELETE', `${this.path}/inbox/${inboxId}`)
      .catch((error: unknown) => log.warn('opencode', 'withdraw-failed', { error: errorMessage(error) }));
  }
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

  private readonly command: string;
  private readonly sessions = new Map<string, Session>();
  private readonly parents = new Map<string, string>();
  /** Requests a person is looking at, so that a reconnect does not ask twice. */
  private readonly asking = new Map<string, AbortController>();
  private readonly followUpListeners = new Set<(followUp: FollowUpRun) => void>();
  private readonly watchers = new Set<(event: OpenCodeEvent) => void>();
  private readonly closing = new AbortController();
  private connection: Promise<Connection> | undefined;

  constructor(private readonly options: OpenCodeAdapterOptions) {
    this.command = options.command ?? 'opencode';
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
    const where = await this.modelsReady();
    const [providers, models] = await Promise.all([
      this.api<Array<{ id: string; name: string }>>('GET', `/api/provider?${where}`),
      this.api<Array<{ id: string; name: string; providerID: string; enabled: boolean }>>('GET', `/api/model?${where}`),
    ]);
    return providers.map(({ id, name }) => ({
      id,
      name,
      models: models
        .filter((model) => model.providerID === id && model.enabled)
        .map((model) => ({ id: model.id, name: model.name })),
    })).filter(({ models: offered }) => offered.length > 0);
  }

  async defaultModel(): Promise<AgentModelRoute | undefined> {
    const where = await this.modelsReady();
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
      .catch((error: unknown) => activity.fail(errorMessage(error)));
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
    const session = new Session(id, this.api, options);
    this.sessions.set(id, session);
    return session;
  }

  private async start(activity: Activity, options: AgentRunOptions, fresh: boolean): Promise<void> {
    const { session } = activity;
    try {
      await session.open(fresh);
    } catch (error) {
      this.sessions.delete(session.id);
      return activity.fail(errorMessage(error), error instanceof OpenCodeError && !fresh);
    }
    await session.prepare();
    if (activity.stopRequested) return activity.complete('interrupted');
    activity.sent(await session.prompt(options.prompt, options.images, 'queue'));
  }

  private async compact(session: Session): Promise<NativeCommandResult> {
    const ended = this.next((event) => event.data.sessionID === session.id &&
      (event.type === 'session.compaction.ended' || event.type === 'session.compaction.failed'));
    await this.api('POST', `${session.path}/compact`, {});
    const { type, data } = await ended;
    return type === 'session.compaction.ended'
      ? { kind: 'success', text: '' }
      : { kind: 'error', text: (data.error as { message: string }).message };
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
    await this.api('POST', `${activity.session.path}/interrupt`)
      .catch((error: unknown) => log.warn('opencode', 'interrupt-failed', { error: errorMessage(error) }));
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
    const server = await startServer({ command: this.command, env: process.env, mcp: this.options.mcp?.() });
    const client = new OpenCodeClient(server.url, server.password);
    const ended = new AbortController();
    void server.exited.then(() => {
      ended.abort();
      this.connection = undefined;
      const sessions = [...this.sessions.values()];
      this.sessions.clear();
      for (const { activity } of sessions) activity?.fail('OpenCode stopped unexpectedly');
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
    const running = await client.request<Record<string, unknown>>('GET', '/api/session/active');
    for (const { id, path, activity } of this.sessions.values()) {
      if (activity === undefined) continue;
      const [permissions, forms] = await Promise.all([
        client.request<Array<Record<string, unknown>>>('GET', `${path}/permission`),
        client.request<Form[]>('GET', `${path}/form`),
      ]);
      for (const data of permissions) this.dispatch({ type: 'permission.asked', data });
      for (const form of forms) this.dispatch({ type: 'form.created', data: { form } });
      if (id in running) continue;
      await activity.started;
      const messages = await client.request<StoredMessage[]>('GET', `${path}/message?limit=20&order=desc`);
      const last = messages.find((message) => message.type === 'assistant');
      const text = (last?.content ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('\n\n');
      if (text) activity.events.push({ type: 'final_text', content: text });
      if (last?.error) activity.fail(last.error.message);
      else activity.complete('normal');
    }
  }

  private dispatch(event: OpenCodeEvent): void {
    for (const watcher of this.watchers) watcher(event);
    const { type, data } = event;
    if (type === 'session.created' && typeof data.parentID === 'string') {
      this.parents.set(String(data.sessionID), data.parentID);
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
    if (source !== session.id) {
      session.activity?.events.push({ type: 'activity' });
      return;
    }
    if (type === 'session.model.selected') {
      const model = data.model as { id: string; providerID: string };
      session.model = { provider: model.providerID, model: model.id };
      return;
    }
    if (type === 'session.execution.started' && session.activity === undefined) this.followUp(session);
    session.activity?.accept(event);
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
      const outcome = await session.options.onApprovalRequest?.({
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
      const answers = await session.options.onUserQuestion?.({
        requestId: form.id,
        sessionId: session.id,
        questions: formQuestions(form),
        signal,
      });
      if (signal.aborted) return;
      const path = `/api/session/${form.sessionID}/form/${form.id}`;
      if (answers === undefined) await this.api('DELETE', path);
      else await this.api('POST', `${path}/reply`, { answer: formAnswer(form, answers) });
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

  private next(matches: (event: OpenCodeEvent) => boolean): Promise<OpenCodeEvent> {
    return new Promise((resolve) => {
      const watcher = (event: OpenCodeEvent): void => {
        if (!matches(event)) return;
        this.watchers.delete(watcher);
        resolve(event);
      };
      this.watchers.add(watcher);
    });
  }

  /** A directory's providers are loaded on its first use; until then OpenCode lists none. */
  private async modelsReady(): Promise<string> {
    await this.connect();
    const where = locationQuery(this.options.stateDir);
    const loaded = this.next(({ type }) => type === 'model.updated');
    if ((await this.api<unknown[]>('GET', `/api/model?${where}`)).length === 0) {
      await Promise.race([loaded, new Promise((resolve) => { setTimeout(resolve, MODELS_READY_TIMEOUT_MS).unref(); })]);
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
