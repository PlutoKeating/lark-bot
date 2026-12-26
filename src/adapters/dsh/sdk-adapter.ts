import { HarnessClient, type HarnessClientOptions } from '@deepseek-ai/dsh-sdk-client';
import { agentEnvironment, commandAvailability } from '../kit/command.js';
import { errorMessage } from '../kit/errors.js';
import { QUIET_MEMORY } from '../kit/memory.js';
import type {
  AgentAdapter,
  AgentAvailability,
  AgentEvent,
  AgentModelRoute,
  AgentRun,
  AgentRunOptions,
  FollowUpRun,
  McpEndpoint,
  ModelListing,
  NativeCommandResult,
} from '../types.js';
import type { SdkLaunchSpec } from './sdk-runtime.js';
import { versionProblem } from './config/dsh-compat.js';
import { LARK_MODELS, SESSION_META } from './sdk-extension.js';
import { SdkRuntime } from './sdk-session.js';

/** A cold dsh boot composes the whole profile; slow disks need far more than the SDK's 10 s. */
const INITIALIZE_TIMEOUT_MS = 90_000;

export interface SdkAdapterOptions {
  /** How to start the SDK runtime subprocess now; someone may install dsh while the bot runs. */
  launch: () => SdkLaunchSpec;
  /** The model of a run that names none, for a profile that cannot be asked; otherwise dsh says it. */
  defaultRoute?: AgentModelRoute;
  /** Told which model dsh uses by default, whenever it was asked. */
  onDefault?: (route: AgentModelRoute) => Promise<void>;
  /** Where dsh finds the tools of the bot; read when a process starts. */
  tools?: () => McpEndpoint | undefined;
  /** False when the profile runs dsh's official SDK server without the bridge extension. */
  bridgeServer?: boolean;
  /** Identifies the dsh configuration a process started with; a change replaces idle processes. */
  revision?: () => string;
  /** Brings the managed profile up to date before a process starts. */
  prepare?: () => Promise<void>;
  /** Upper limit of what the model writes in one answer. */
  maxTokens?: number;
  /** Injectable client factory for tests. */
  clientFactory?: (cwd: string, options: HarnessClientOptions, shared: boolean) => HarnessClient;
}

/**
 * The published client resolves a dsh installation by itself; the bridge has
 * already located (or been told) which dsh to run, so it passes the process
 * launch directly.
 */
function launchClient(
  launch: SdkLaunchSpec,
  cwd: string,
  options: HarnessClientOptions,
  shared: boolean,
): HarnessClient {
  const Client = HarnessClient as unknown as new (
    options: HarnessClientOptions,
    runtime: object,
  ) => HarnessClient;
  return new Client(options, {
    command: launch.command,
    args: launch.args,
    cwd,
    environment: () => shared ? { ...agentEnvironment(), ...QUIET_MEMORY } : agentEnvironment(),
    description: `dsh profile "${launch.profile}"`,
    initializeTimeoutMs: options.initializeTimeoutMs ?? INITIALIZE_TIMEOUT_MS,
  });
}

/**
 * Official DeepSeek Harness SDK adapter: one live dsh process per
 * scope/workspace, native session continuation across bridge restarts, turn
 * steering, per-turn cancellation and live assistant output.
 */
export class SdkDshAdapter implements AgentAdapter {
  private readonly launch: () => SdkLaunchSpec;
  private readonly standard: AgentModelRoute | undefined;
  private readonly onDefault: NonNullable<SdkAdapterOptions['onDefault']>;
  private readonly tools: () => McpEndpoint | undefined;
  private readonly bridgeServer: boolean;
  private readonly revision: () => string;
  private readonly maxTokens: number | undefined;
  private readonly prepare: () => Promise<void>;
  private readonly clientFactory: NonNullable<SdkAdapterOptions['clientFactory']>;
  private readonly runtimes = new Map<string, SdkRuntime>();
  /** Replaced processes that still finish their last run. */
  private readonly draining = new Set<SdkRuntime>();
  private readonly followUpListeners = new Set<(followUp: FollowUpRun) => void>();
  private disposed = false;

  constructor(options: SdkAdapterOptions) {
    this.launch = options.launch;
    this.standard = options.defaultRoute;
    this.onDefault = options.onDefault ?? (() => Promise.resolve());
    this.tools = options.tools ?? (() => undefined);
    this.bridgeServer = options.bridgeServer ?? true;
    this.revision = options.revision ?? (() => '');
    this.maxTokens = options.maxTokens;
    this.prepare = options.prepare ?? (() => Promise.resolve());
    this.clientFactory = options.clientFactory ??
      ((cwd, clientOptions, shared) => launchClient(this.launch(), cwd, clientOptions, shared));
  }

  async checkAvailability(): Promise<AgentAvailability> {
    const { command, args } = this.launch();
    // Without the profile: `--version` answers before dsh would load one.
    const found = await commandAvailability(command, [...args.slice(0, args.indexOf('--profile')), '--version']);
    const problem = found.version === undefined ? undefined : versionProblem(found.version);
    return problem === undefined ? found : { ...found, ok: false, error: problem };
  }

  /** Ask a process that already runs with the current configuration, or a short-lived one. */
  async listModels(): Promise<ModelListing> {
    const listing = await this.askForModels();
    if (listing.default) await this.onDefault(listing.default);
    return listing;
  }

  private async askForModels(): Promise<ModelListing> {
    const revision = this.revision();
    const running = [...this.runtimes.values()].find((runtime) => runtime.serving && runtime.revision === revision);
    if (running) return running.listModels();
    await this.prepare();
    const client = this.clientFactory(process.cwd(), {}, false);
    try {
      return await client.request(LARK_MODELS, {}, INITIALIZE_TIMEOUT_MS) as ModelListing;
    } finally {
      await client.close();
    }
  }

  run(options: AgentRunOptions): AgentRun {
    const route = chosenRoute(options);
    if (route) return this.runWith(options, route);
    return deferredRun(options.runId, this.defaultRoute().then((standard) =>
      // The bot ended meanwhile: the task stays unfinished.
      this.disposed ? new Promise<AgentRun>(() => undefined) : this.runWith(options, standard)));
  }

  private async defaultRoute(): Promise<AgentModelRoute> {
    const route = this.standard ?? (await this.listModels()).default;
    if (!route) throw new Error('DeepSeek Harness has no default model. Choose one with /model.');
    return route;
  }

  private runWith(options: AgentRunOptions, route: AgentModelRoute): AgentRun {
    const cwd = options.cwd ?? process.cwd();
    const runtime = this.runtimeFor(options.runtimeKey ?? cwd, cwd, route, options.shared === true);
    // Two prompts can race for one persisted binding; the second gets its own session.
    const taken = options.sessionId !== undefined && this.isSessionActive(options.sessionId);
    return runtime.run(taken ? { ...options, sessionId: undefined } : options);
  }

  onFollowUp(listener: (followUp: FollowUpRun) => void): void {
    this.followUpListeners.add(listener);
  }

  newSessionId(): string {
    return SdkRuntime.newSessionId();
  }

  toolCallSession(meta: Record<string, unknown>): string | undefined {
    const sessionId = meta[SESSION_META];
    return typeof sessionId === 'string' ? this.rootSessionId(sessionId) : undefined;
  }

  /** The conversation a subagent session works for; its own id when it is a conversation itself. */
  private rootSessionId(sessionId: string): string {
    return this.liveRuntimes().find((runtime) => runtime.owns(sessionId))?.rootOf(sessionId) ?? sessionId;
  }

  async refreshPermissions(): Promise<void> {
    await Promise.all(this.liveRuntimes().map((runtime) => runtime.refreshPermissions()));
  }

  async selectModel(sessionId: string, route: AgentModelRoute): Promise<boolean> {
    return await this.liveRuntimes().find((runtime) => runtime.owns(sessionId))?.selectModel(sessionId, route) ?? false;
  }

  async pauseGoals(belongs: (sessionId: string) => boolean): Promise<number> {
    return (await Promise.all(this.liveRuntimes().map((runtime) => runtime.pauseGoals(belongs)))).reduce((sum, paused) => sum + paused, 0);
  }

  async nativeCommand(options: AgentRunOptions & { sessionId: string }, line: string, fresh: boolean): Promise<NativeCommandResult> {
    const cwd = options.cwd ?? process.cwd();
    const runtime = this.liveRuntimes().find((candidate) => candidate.isActive(options.sessionId)) ??
      this.runtimeFor(options.runtimeKey ?? cwd, cwd, chosenRoute(options) ?? await this.defaultRoute(), options.shared === true);
    return runtime.command(options, line, fresh);
  }

  /** Any persisted session can be reopened unless a turn is using it right now. */
  canResume(sessionId: string): boolean {
    return !this.isSessionActive(sessionId);
  }

  /** Close every runtime subprocess. */
  async dispose(): Promise<void> {
    this.disposed = true;
    const runtimes = [...this.runtimes.values(), ...this.draining];
    this.runtimes.clear();
    this.draining.clear();
    await Promise.all(runtimes.map((runtime) => runtime.abandon()));
  }

  private isSessionActive(sessionId: string): boolean {
    return this.liveRuntimes().some((runtime) => runtime.isActive(sessionId));
  }

  private liveRuntimes(): SdkRuntime[] {
    return [...this.runtimes.values(), ...this.draining].filter((runtime) => !runtime.dead);
  }

  private runtimeFor(runtimeKey: string, cwd: string, route: AgentModelRoute, shared: boolean): SdkRuntime {
    if (this.disposed) throw new Error('SdkDshAdapter is disposed');
    const key = shared ? `shared ${runtimeKey}` : runtimeKey;
    const existing = this.runtimes.get(key);
    const revision = this.revision();
    let after: Promise<unknown> | undefined;
    if (existing) {
      if (
        !existing.dead &&
        existing.revision === revision &&
        existing.cwd === cwd &&
        existing.route.provider === route.provider &&
        existing.route.model === route.model
      ) return existing;
      // Route and configuration belong to the process, so changing either
      // starts a new one; the old process finishes what it is doing first.
      this.draining.add(existing);
      const closed = existing.whenIdle()
        .then(() => existing.close())
        .then(() => this.draining.delete(existing));
      if (!existing.busy) after = closed;
    }
    let runtime!: SdkRuntime;
    const client = this.clientFactory(cwd, {
      onUserQuestion: (request, { signal }) => runtime.answerQuestion(request, signal),
    }, shared);
    runtime = new SdkRuntime({
      client,
      cwd,
      route,
      bridgeServer: this.bridgeServer,
      revision,
      ...(this.maxTokens === undefined ? {} : { maxTokens: this.maxTokens }),
      prepare: async () => {
        await after;
        await this.prepare();
      },
      ...(this.bridgeServer ? { tools: this.tools } : {}),
      onFollowUp: (sessionId, run) => {
        for (const listener of this.followUpListeners) {
          listener({ runtimeKey, sessionId, cwd, ...route, run });
        }
      },
    });
    this.runtimes.set(key, runtime);
    return runtime;
  }
}

function chosenRoute({ provider, model }: AgentRunOptions): AgentModelRoute | undefined {
  return provider === undefined || model === undefined ? undefined : { provider, model };
}

/** A run that can only start once the default model is known. */
function deferredRun(runId: string, pending: Promise<AgentRun>): AgentRun {
  async function* events(): AsyncGenerator<AgentEvent> {
    let run: AgentRun;
    try {
      run = await pending;
    } catch (error) {
      yield { type: 'error', message: errorMessage(error), terminationReason: 'failed' };
      return;
    }
    yield* run.events;
  }
  return {
    runId,
    events: events(),
    steer: async (input) => (await pending).steer(input),
    stop: async () => (await pending).stop(),
    waitForExit: async (timeoutMs) => (await pending).waitForExit(timeoutMs),
  };
}
