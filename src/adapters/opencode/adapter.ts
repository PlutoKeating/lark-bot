import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { log } from '../../core/logger.js';
import { writeFileAtomic } from '../../platform/atomic-write.js';
import { RunActivity } from '../kit/activity.js';
import { agentEnvironment, commandAvailability } from '../kit/command.js';
import { errorMessage } from '../kit/errors.js';
import { isMemoryServer } from '../kit/memory.js';
import type {
  AgentAdapter,
  AgentAdapterOptions,
  AgentAvailability,
  AgentEvent,
  AgentModelRoute,
  AgentRun,
  AgentRunOptions,
  FollowUpRun,
  ModelListing,
  NativeCommandResult,
  SteerInput,
  SteerReceipt,
} from '../types.js';
import { OpenCodeClient, OpenCodeError, Unresponsive, type OpenCodeEvent } from './client.js';
import { startServer, type OpenCodeServer, type OpenCodeServerOptions } from './server.js';
import { EventTranslator, formAnswer, formQuestions, type Form } from './translate.js';

interface Rule {
  action: string;
  resource: string;
  effect: 'allow' | 'deny' | 'ask';
}

function matches(pattern: string, value: string): boolean {
  const source = pattern.replaceAll(/[.+^${}()|[\]\\]/gu, '\\$&').replaceAll('*', '.*').replaceAll('?', '.');
  return new RegExp(`^${source}$`, 'su').test(value);
}

/** Whoever sets this wants no limits at all, the agent's own included. */
const ASK_NEVER: readonly Rule[] = [{ action: '*', resource: '*', effect: 'allow' }];

/**
 * How long OpenCode may take to answer at first, and after a fresh start. When the system has no file watch left to give
 * (128 per user on many Linux systems, shared by editors, builds and agents) OpenCode never comes back to its first request.
 * It then starts anew without watching files; a project that really is slow to load gets the longer time.
 */
const LOAD_LIMITS_MS: readonly [number, number] = [10_000, 60_000];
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
  permissions?: Rule[];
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

function locationQuery(cwd: string): string {
  return `location[directory]=${encodeURIComponent(cwd)}`;
}

function attachments(images: readonly string[] | undefined): { files?: Array<{ uri: string; name: string }> } {
  return images?.length ? { files: images.map((path) => ({ uri: pathToFileURL(path).href, name: basename(path) })) } : {};
}

/** One contiguous busy interval of a session and its subagents, shown to the user as one run. */
async function within<T>(work: Promise<T>, limitMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Unresponsive()), limitMs);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

class Activity extends RunActivity {
  private readonly translator = new EventTranslator();
  /** Until the prompt is delivered, the session may still be finishing something older. */
  private awaiting: string | undefined;
  /** Whether the session itself works; its subagents may go on after its turn. */
  private inTurn = true;
  private lastEnd: OpenCodeEvent | undefined;
  private readonly subagents = new Set<string>();
  /** A subagent ended during this turn, so its result may still wake the session. */
  private resultDue = false;
  private wake: NodeJS.Timeout | undefined;

  constructor(readonly session: Session, readonly prompted: boolean) {
    super({ sessionId: session.id, cwd: session.options.cwd, model: session.model?.model });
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
    for (const id of [this.awaiting, ...this.pendingSteers]) if (id !== undefined && !waiting.has(id)) this.deliver(id);
    for (const id of subagents) this.subagentStarted(id);
    for (const id of this.working) if (!subagents.includes(id)) this.subagentEnded(id);
    if (end === undefined) this.inTurn = true;
    else if (this.inTurn && this.awaiting === undefined) {
      if (said) this.events.push({ type: 'final_text', content: said });
      this.accept(end);
    }
  }

  protected withdraw(inboxId: string): Promise<'inserted' | 'dropped'> {
    return this.session.withdraw(inboxId);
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

  override deliver(inboxId: string): void {
    if (this.awaiting === inboxId) this.awaiting = undefined;
    super.deliver(inboxId);
  }

  protected override end(event: AgentEvent): void {
    clearTimeout(this.wake);
    super.end(event);
  }
}

/** A session the bridge opened on the running server. */
class Session {
  /** Whether the server at work knows this session. */
  opened = false;
  activity: Activity | undefined;
  model: AgentModelRoute | undefined;
  private opening: Promise<void> | undefined;
  /** Rules for the memory tools where others read along; the user's own ones apply to everything else. */
  private memoryRules: readonly Rule[] = [];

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
    this.opened = true;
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
    const [agents, servers] = await Promise.all([
      this.api<Array<{ id: string; permissions: Rule[] }>>('GET', `/api/agent?${locationQuery(this.options.cwd!)}`),
      this.api<Array<{ name: string }>>('GET', `/api/mcp?${locationQuery(this.options.cwd!)}`),
    ]);
    const own = (agents.find(({ id }) => id === info.agent) ?? agents[0])?.permissions ?? [];
    this.memoryRules = servers.filter(({ name }) => isMemoryServer(name))
      .map(({ name }): Rule => ({ action: `${name}_*`, resource: '*', effect: 'ask' }))
      // What the user forbids stays forbidden.
      .filter(({ action }) => own.findLast((rule) => matches(rule.action, action))?.effect !== 'deny');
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

  isMemory(action: string): boolean {
    return this.memoryRules.some((rule) => matches(rule.action, action));
  }

  /** Added to what the user configured in OpenCode. */
  rules(): readonly Rule[] {
    if (this.options.bypassPermissions?.() === true) return ASK_NEVER;
    return this.options.shared === true ? this.memoryRules : [];
  }

  async applyPermissions(): Promise<void> {
    await this.api('PATCH', this.path, { permissions: this.rules() });
    await this.applyToSubagents(this.id);
  }

  /** A subagent got a copy of the rules when it was made, and can be asked to go on long after they changed. */
  private async applyToSubagents(parent: string): Promise<void> {
    const children = await this.api<SessionInfo[]>('GET', `/api/session?parentID=${parent}&limit=1000`);
    await Promise.all(children.map(async ({ id, permissions = [] }) => {
      const own = permissions.filter((rule) => !(rule.action === '*' && rule.effect === 'allow')
        && !this.memoryRules.some(({ action }) => action === rule.action));
      await this.api('PATCH', `/api/session/${id}`, { permissions: [...this.rules(), ...own] });
      await this.applyToSubagents(id);
    }));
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
      // For plugins, not for the model: others can see this conversation.
      ...(this.options.shared === true ? { metadata: { audience: 'shared' } } : {}),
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

/** Without tools a model cannot work on code. */
function usable({ enabled, capabilities, status }: ModelInfo): boolean {
  return enabled && capabilities.tools && status !== 'deprecated';
}

interface Connection {
  server: OpenCodeServer;
  client: OpenCodeClient;
}

/** OpenCode V2, and what is built on it such as Ultra Code: one `opencode serve` for every project. */
export class OpenCodeAdapter implements AgentAdapter {
  private readonly command: string;
  /** For the commands of a session, whatever the server itself was started with. */
  private readonly environment: NodeJS.ProcessEnv;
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
  private withoutWatcher = false;
  /** A server that did not respond and is being replaced; what waits for it goes on with the next one. */
  private readonly replaced = new WeakSet<OpenCodeServer>();

  constructor(
    private readonly options: AgentAdapterOptions,
    private readonly launchWith: Pick<OpenCodeServerOptions, 'env' | 'config'> = { env: agentEnvironment() },
    extraEnv: Readonly<Record<string, string>> = {},
    private readonly loadLimitsMs = LOAD_LIMITS_MS,
  ) {
    this.command = options.command ?? 'opencode';
    this.environment = { ...agentEnvironment(), ...extraEnv };
  }

  newSessionId(): string {
    return `ses_${randomUUID().replaceAll('-', '')}`;
  }

  toolCallSession(meta: Record<string, unknown>): string | undefined {
    const session = meta['ai.opencode/sessionID'];
    return typeof session === 'string' ? this.rootSessionId(session) : undefined;
  }

  checkAvailability(): Promise<AgentAvailability> {
    return commandAvailability(this.command);
  }

  run(options: AgentRunOptions): AgentRun {
    // Two prompts can race for one persisted session; the second gets its own.
    const resumed = options.sessionId !== undefined && this.canResume(options.sessionId)
      ? options.sessionId
      : undefined;
    const session = this.sessionFor(resumed ?? this.newSessionId(), options);
    const activity = new Activity(session, true);
    session.track(activity);
    activity.started = this.start(activity, options, resumed === undefined)
      .catch((error: unknown) => this.failed(activity, error));
    return this.handleFor(options.runId, activity);
  }

  canResume(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.activity === undefined;
  }

  onFollowUp(listener: (followUp: FollowUpRun) => void): void {
    this.followUpListeners.add(listener);
  }

  /** The conversation a subagent works for; a conversation's own id otherwise. */
  private rootSessionId(sessionId: string): string {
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
      return { kind: 'error', text: `OpenCode has no /${name} command` };
    }
    await this.api('POST', `${session.path}/command`, { name, text });
    return { kind: 'success', text: '' };
  }

  async dispose(): Promise<void> {
    this.closing.abort();
    const connection = await this.connection?.catch(() => undefined);
    await connection?.server.stop();
  }

  private readonly api: OpenCodeClient['request'] = async (method, path, body, timeoutMs) =>
    (await this.connect()).client.request(method, path, body, timeoutMs);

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
    if (activity.stopRequested) return;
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
    return activity.handle(runId, {
      steer: (input) => this.steer(activity, input),
      stop: () => this.stop(activity),
    });
  }

  private async steer(activity: Activity, input: SteerInput): Promise<SteerReceipt | undefined> {
    await activity.started;
    if (!activity.active || activity.stopRequested) return undefined;
    return activity.addSteer(await activity.session.prompt(input.prompt, input.images, 'steer'), input.display);
  }

  private async stop(activity: Activity): Promise<void> {
    if (!activity.active) return;
    activity.stopRequested = true;
    // Nothing was handed over yet, so there is nothing to wait for.
    if (!activity.session.opened) return activity.complete('interrupted');
    await activity.started;
    if (!activity.active) return;
    await Promise.all([activity.session.id, ...activity.working].map((id) => activity.session.interrupt(id)));
    if (!await activity.settledWithin(this.options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS)) activity.complete('interrupted');
  }

  private connect(limitMs = this.loadLimitsMs[1]): Promise<Connection> {
    this.connection ??= this.launch(limitMs).catch((error: unknown) => {
      this.connection = undefined;
      throw error;
    });
    return this.connection;
  }

  private async launch(limitMs: number): Promise<Connection> {
    this.closing.signal.throwIfAborted();
    await mkdir(this.options.stateDir, { recursive: true });
    const mcp = this.options.mcp?.();
    const authorizationFile = join(this.options.stateDir, 'mcp-authorization');
    if (mcp) await writeFileAtomic(authorizationFile, `Bearer ${mcp.token}`, { mode: 0o600 });
    const server = await startServer({
      command: this.command, ...this.launchWith,
      env: { ...this.launchWith.env, ...(this.withoutWatcher ? { OPENCODE_DISABLE_FILEWATCHER: '1' } : {}) },
      mcp: mcp && { url: mcp.url, authorizationFile },
    });
    const client = new OpenCodeClient(server.url, server.password);
    const ended = new AbortController();
    void server.exited.then(() => {
      ended.abort();
      if (this.replaced.has(server)) return;
      const sessions = [...this.sessions.values()];
      this.sessions.clear();
      this.forgetServer();
      for (const { activity } of sessions) if (activity) this.failed(activity, SERVER_LOST);
      for (const asking of this.asking.values()) asking.abort();
    });
    const listening = new Promise<void>((ready) => { void this.listen(client, AbortSignal.any([ended.signal, this.closing.signal]), ready); });
    try {
      await within(listening, limitMs);
    } catch (error) {
      this.replaced.add(server);
      await server.stop(0);
      throw error;
    }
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

  /** An OpenCode started by a command must not take over the configuration of this one. Subagents do not inherit this. */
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
    await this.ask(id, async (signal) => {
      const source = data.source as { id: string } | undefined;
      const metadata = data.metadata as { input?: unknown } | undefined;
      const toolName = String(data.action);
      const resources = data.resources as string[];
      const toolInput = metadata?.input ?? resources.join('\n');
      const decision = session.options.bypassPermissions?.() === true ? { outcome: 'allowed-once' as const } : await session.options.onApprovalRequest?.({
        id,
        ...(source === undefined ? {} : { callId: source.id }),
        sessionId: session.id,
        toolName,
        reason: typeof data.message === 'string' ? data.message : undefined,
        toolInput,
        ...(session.isMemory(toolName) ? { personal: true as const } : {}),
        signal,
        options: [
          { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        ],
      });
      await this.api('POST', `/api/session/${String(data.sessionID)}/permission/${id}/reply`, {
        decision: decision?.outcome === 'allowed-once' ? 'once' : 'reject',
        ...(decision?.denial === undefined ? {} : { message: decision.denial }),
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

  async listModels(): Promise<ModelListing> {
    const where = await this.location(this.options.stateDir);
    const [providers, models, standard] = await Promise.all([
      this.api<Array<{ id: string; name: string }>>('GET', `/api/provider?${where}`),
      this.models(where),
      this.api<{ id: string; providerID: string } | null>('GET', `/api/model/default?${where}`),
    ]);
    const newestFirst = models.filter(usable).sort((a, b) => b.time.released - a.time.released);
    return {
      providers: providers.map(({ id, name }) => ({
        id, displayName: name,
        models: newestFirst.filter(({ providerID }) => providerID === id).map((model) => ({ id: model.id, name: model.name })),
      })),
      ...(standard ? { default: { provider: standard.providerID, model: standard.id } } : {}),
    };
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
    const where = locationQuery(directory);
    for (let fresh = false; ; fresh = true) {
      const limitMs = this.loadLimitsMs[fresh ? 1 : 0];
      let connection: Connection | undefined;
      try {
        connection = await this.connect(limitMs);
        await this.load(directory, where, limitMs);
        return where;
      } catch (error) {
        const gone = connection !== undefined && this.replaced.has(connection.server);
        if (this.closing.signal.aborted || !(error instanceof Unresponsive || gone)) throw error;
        log.warn('opencode', 'unresponsive', { directory, fresh });
        this.withoutWatcher = true;
        if (connection && !gone) await this.replace(connection);
        if (fresh) throw new Unresponsive();
      }
    }
  }

  private load(directory: string, where: string, limitMs: number): Promise<void> {
    const loading = this.loaded.get(directory) ?? within((async () => {
      const loaded = this.announced.has(directory) ? undefined : this.next(() => this.announced.has(directory));
      await this.api('GET', `/api/model?${where}`, undefined, limitMs);
      await loaded;
      await this.models(where);
    })(), limitMs);
    this.loaded.set(directory, loading);
    return loading.catch((error: unknown) => {
      if (this.loaded.get(directory) === loading) this.loaded.delete(directory);
      throw error;
    });
  }

  /** Left alone it would keep every later message waiting too. It stays while it works for somebody else. */
  private async replace({ server }: Connection): Promise<void> {
    const sessions = [...this.sessions.values()];
    if (sessions.some(({ activity, opened }) => activity && opened)) return;
    this.replaced.add(server);
    for (const { id, opened } of sessions) if (opened) this.sessions.delete(id);
    this.forgetServer();
    await server.stop(0);
  }

  private forgetServer(): void {
    this.connection = undefined;
    this.announced.clear();
    this.loaded.clear();
    this.releaseWatchers();
  }
}
