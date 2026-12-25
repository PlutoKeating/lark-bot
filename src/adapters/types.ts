export interface AgentModelRoute {
  provider: string;
  model: string;
}

/** A company or gateway whose models the agent can use once it has a key for it. */
export interface AgentService {
  id: string;
  name: string;
  connected: boolean;
  /** What it needs to know besides the key, such as an account id. */
  fields: Array<{ key: string; title: string; placeholder: string }>;
}

export type ServiceConnection =
  /** `problem` is what the service said when it was tried, for example that the account has no balance. */
  | { ok: true; problem?: string }
  /** The service refused the key; nothing was stored. */
  | { ok: false };

/** Lets people give the agent its keys from the chat. The agent stores them, never the bridge. */
export interface AgentServices {
  list(): Promise<AgentService[]>;
  /** Store a key in place of the one before, after trying it. */
  connect(id: string, key: string, fields: Record<string, string>): Promise<ServiceConnection>;
  disconnect(id: string): Promise<void>;
}

/** A provider the agent can use right now, with the models it offers. */
export interface AgentProvider {
  id: string;
  name: string;
  models: ReadonlyArray<{ id: string; name: string }>;
}

/** A model of a provider. `unserved` ones are offered by the provider, but the agent has to be told about them first. */
export interface OfferedModel {
  id: string;
  name?: string;
  unserved?: true;
}

export interface ProviderSummary {
  id: string;
  displayName: string;
  /** Empty while the provider cannot be used. The newest comes first where the agent knows. */
  models: OfferedModel[];
  /** Whether it is set up in the agent's configuration, and can be changed there. */
  managed: boolean;
  credentialRef?: string;
  /** Why the list could not be refreshed, and when the one shown here was read. */
  stale?: { reason: string; since?: number };
}

/** A provider to set up: one the agent ships, or the address of any other. */
export interface ProviderDraft {
  id: string;
  baseURL?: string;
  api?: string;
  /** Models of an address that does not list its own. */
  models?: string[];
}

export interface ProviderInput {
  id: string;
  displayName?: string;
  /** The name its key is stored under. */
  credentialRef?: string;
  api?: string;
  baseURL?: string;
  models?: ModelEntry[];
}

export interface ModelEntry {
  id: string;
  name?: string;
  inputModalities?: Array<'text' | 'image'>;
}

/**
 * The providers, models and keys of one agent, kept where the agent itself keeps them: what is set up in the chat
 * also works on the computer, and the other way round. Errors are written for the person who made the change.
 */
export interface ProviderManager {
  /** Wire protocols an address of one's own may speak. */
  readonly protocols: readonly string[];

  /** The providers that are set up or signed in, with the models each offers now; the last list where one cannot be refreshed. */
  listProviders(options?: { refresh?: boolean }): Promise<ProviderSummary[]>;
  /** Providers that can be set up with nothing but a key, the best known first. */
  availableProviders(): Promise<Array<{ id: string; name: string }>>;
  /** Models added by hand, by provider. */
  writtenModels(): Promise<Map<string, string[]>>;
  /** How a provider is called, from what is known without asking anyone. */
  providerName(id: string): string;

  /** The address as the agent needs it, without the parts people paste along; throws when it is none. */
  normalizeAddress(url: string, provider?: string): string;
  newProviderId(baseURL: string): string;
  /** Set up a provider whose key is stored already, and read its models with it. */
  connectProvider(draft: ProviderDraft, credentialRef: string): Promise<ProviderSummary & { problem?: string }>;
  upsertProvider(input: ProviderInput): Promise<void>;
  /** The fields of `upsertProvider` that this provider has. */
  editableFields(provider: string): ReadonlyArray<'baseURL' | 'displayName' | 'api' | 'credentialRef' | 'models'>;
  removeProvider(id: string): Promise<boolean>;
  addModel(provider: string, model: ModelEntry): Promise<void>;
  removeModel(provider: string, model: string): Promise<boolean>;

  /** Find a model someone asks for, `provider/model` or its name alone, among those that can be used now. */
  resolveModelRoute(selection: string): Promise<AgentModelRoute | undefined>;
  /** The same, and makes sure that the agent serves the model. That can change its configuration, which only admins may do. */
  useModel(selection: string, admin: boolean): Promise<AgentModelRoute | undefined>;
  /** Where a model leads without asking the provider. */
  routeOf(selection: string): Promise<AgentModelRoute | undefined>;
  /** The route of a model for a run. It was checked when it was chosen, so a provider that cannot list its models does not stop it. */
  resolveRuntimeModelRoute(selection: string): Promise<AgentModelRoute | undefined>;
  /** The model the agent uses when none was chosen in the chat. */
  defaultModelSelection(): Promise<AgentModelRoute | undefined>;
  setDefaultModel(selection: string): Promise<AgentModelRoute>;

  /** The name a provider's key is stored under when nothing else was chosen. */
  credentialNameFor(provider: string): string;
  /** Throws when a key cannot be stored under this name. */
  validateCredentialRef(ref: string): void;
  listCredentialRefs(): Promise<string[]>;
  hasCredential(ref: string): Promise<boolean>;
  setCredential(ref: string, value: string): Promise<void>;
  removeCredential(ref: string): Promise<boolean>;
}

export type AgentEvent =
  | { type: 'system'; sessionId: string | undefined; cwd: string | undefined; model: string | undefined }
  /** The session continues with another model. */
  | { type: 'model'; provider: string; model: string }
  | { type: 'text'; delta: string }
  /** The current text segment is complete and can be shown as one message. */
  | { type: 'text_end' }
  | { type: 'final_text'; content: string }
  | { type: 'thinking'; delta: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; output: string; isError: boolean }
  | {
      type: 'usage';
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
    }
  /** A model attempt failed and will be retried: unfinished text and unstarted tools are void. */
  | { type: 'attempt_discarded'; toolIds: string[] }
  /** A steered user message entered the conversation before the next model step. */
  | { type: 'steered'; text: string }
  /** Work that has no visible output of its own (for example a running subagent). */
  | { type: 'activity' }
  | { type: 'notice'; notice: 'model-retry' | 'max-tokens' }
  | { type: 'context_usage'; usedTokens: number; contextWindow: number }
  | { type: 'done'; sessionId: string | undefined; terminationReason: 'normal' | 'interrupted' | 'timeout' }
  | {
      type: 'error';
      message: string;
      terminationReason: 'failed' | 'interrupted' | 'timeout';
      /** The agent refused to resume the session, so nothing of the prompt ran. */
      resumeRejected?: true;
    };

export type ApprovalOptionKind = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';

export interface ApprovalOption {
  optionId: string;
  name: string;
  kind: ApprovalOptionKind;
}

export interface ApprovalRequest {
  id: string;
  /** Runtime tool-call identity shown for audit; card action uses the unique id above. */
  callId?: string;
  sessionId: string | undefined;
  toolName: string;
  reason: string | undefined;
  /** Exact arguments already presented for this tool call, when available. */
  toolInput?: unknown;
  /** Only a person or a full bypass may allow it; approving tools automatically does not. */
  guarded?: boolean;
  /**
   * `low` changes nothing and runs without asking, unless the conversation denies all tools. `high` needs an
   * approved plan besides the answer of a person (`toolRisk` in `src/policy/`). Without it a person is asked.
   */
  risk?: 'low' | 'high';
  options: readonly ApprovalOption[];
}

/** Why something may not run, and what would change that; the agent reads it. */
export interface PolicyDenial {
  layer: 'plan-gate' | 'permission-policy' | 'tool-approval' | 'file-sandbox';
  reason: string;
  toChange: string;
}

export interface ApprovalDecision {
  outcome: ApprovalOutcome;
  denial?: PolicyDenial;
}

export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable';

export interface AgentRunOptions {
  runId: string;
  /** Stable cancellation/runtime ownership domain (normally scope + workspace). */
  runtimeKey?: string;
  prompt: string;
  cwd: string | undefined;
  sessionId: string | undefined;
  /** Undefined together with `model` leaves the choice to the agent. */
  provider?: string;
  model: string | undefined;
  images: readonly string[] | undefined;
  stopGraceMs: number | undefined;
  /** Trusted inbound transport identity used for event-log echo suppression. */
  origin?: {
    source: 'feishu';
    messageId: string;
    scope: string;
    workspaceCwd: string;
  };
  /** Whether to run without a sandbox and any approval prompt; read again whenever the policy changes. */
  bypassPermissions?: () => boolean;
  /**
   * Asked before a tool runs. The conversation's policy, the plan gate and the person decide, in this order;
   * the agent hands the reason of a refusal to its model as it is (`policyDenialText`).
   */
  onApprovalRequest?: (request: ApprovalRequest) => Promise<ApprovalDecision>;
  /** Runtime question channel ; undefined means dismissed. */
  onUserQuestion?: (request: UserQuestionRequest) => Promise<UserQuestionAnswer[] | undefined>;
}

export interface UserQuestion {
  id: string;
  question: string;
  options: ReadonlyArray<{ label: string; description?: string }>;
  multiSelect: boolean;
}

export interface UserQuestionRequest {
  requestId: string;
  sessionId: string;
  questions: readonly UserQuestion[];
  signal: AbortSignal;
}

export interface UserQuestionAnswer {
  id: string;
  selected: string[];
  custom?: string;
}

/** A turn the agent started by itself, e.g. after a background job or subagent finished. */
export interface FollowUpRun {
  runtimeKey: string;
  sessionId: string;
  cwd: string;
  provider: string;
  model: string;
  run: AgentRun;
}

export interface SteerInput {
  /** Exact text delivered to the model. */
  prompt: string;
  /** Short form shown in the process card. */
  display: string;
  images?: readonly string[];
}

export interface SteerReceipt {
  /** `inserted` once the model sees the message, `dropped` when the run ended first. */
  settled: Promise<'inserted' | 'dropped'>;
}

export interface AgentRun {
  readonly runId: string;
  readonly events: AsyncIterable<AgentEvent>;
  /**
   * Insert a user message before the running turn's next model step, i.e.
   * between tool calls. Resolves to undefined when the run can no longer take
   * it; the caller then handles the message as an ordinary new prompt.
   */
  steer(input: SteerInput): Promise<SteerReceipt | undefined>;
  stop(): Promise<void>;
  waitForExit(timeoutMs: number): Promise<boolean>;
}

/** Answer of a slash command that the runtime itself implements. */
export interface NativeCommandResult {
  kind: 'success' | 'error';
  text: string;
}

export interface AgentAvailability {
  ok: boolean;
  error: string | undefined;
  version: string | undefined;
}

/** Where an agent finds the tools of the bridge: a streamable-HTTP MCP server on this computer. */
export interface McpEndpoint {
  url: string;
  token: string;
}

export interface AgentAdapterOptions {
  /** The agent's executable, when it is not on PATH under its usual name. */
  command?: string | undefined;
  /** Files of the adapter that belong to no project. */
  stateDir: string;
  /** How long a stopped turn may take to end by itself. */
  stopGraceMs?: number;
  /** Read when the agent starts, once the tools are being served. */
  mcp?: () => McpEndpoint | undefined;
}

/** Everything the rest of the bot knows about an agent before using it. */
export interface AgentDefinition {
  /** Kept in session records and settings, so it never changes. */
  readonly id: string;
  /** What people call it. */
  readonly name: string;
  /** Where people learn how to install it. */
  readonly homepage: string;
  /** Creating an adapter starts nothing. The agent starts when it is needed for the first time. */
  create(options: AgentAdapterOptions): AgentAdapter;
}

/**
 * One agent, driven as a backend. The optional members are capabilities: where one is absent the bot
 * does not offer what depends on it. `test/contract/` describes the behavior behind this interface.
 */
export interface AgentAdapter {
  /** Whether the agent is installed and new enough, without starting it. */
  checkAvailability(): Promise<AgentAvailability>;

  // Conversations
  run(options: AgentRunOptions): AgentRun;
  /** An id this agent accepts for a session that does not exist yet. */
  newSessionId(): string;
  /** Whether `run()` can continue this session now; otherwise the chat history goes along with the prompt. */
  canResume(sessionId: string): boolean;
  /** The conversation a call of one of the bridge's tools belongs to, from the metadata sent along with it. */
  toolCallSession(meta: Record<string, unknown>): string | undefined;
  /** Observe turns that start without a prompt of the bridge, such as the next round of a goal. */
  onFollowUp(listener: (followUp: FollowUpRun) => void): void;
  /** Apply `bypassPermissions` again to every open session, running or idle. */
  refreshPermissions(): Promise<void>;

  // Models
  /** What is set up in the agent: providers, models and keys. */
  readonly providers?: ProviderManager;
  /** Providers and models the agent can use right now, the newest model of each first. */
  listProviders(): Promise<AgentProvider[]>;
  /** The model the agent uses when none was chosen. */
  defaultModel(): Promise<AgentModelRoute | undefined>;
  /** Move an open session to another model from its next step on. False when it stays as it is. */
  selectModel(sessionId: string, route: AgentModelRoute): Promise<boolean>;

  /** Absent when keys cannot be set from outside the agent. */
  readonly services?: AgentServices;
  /**
   * Run one of the agent's own slash commands, `/compact` and `/goal` among them, without a model turn.
   * `fresh` opens a new session under the given id; turns the command starts arrive through `onFollowUp`.
   */
  nativeCommand?(options: AgentRunOptions & { sessionId: string }, line: string, fresh: boolean): Promise<NativeCommandResult>;

  /** Keep the goal of a session from starting its next round, also while nothing runs. True when one was in progress. */
  pauseGoals?(sessionId: string): Promise<boolean>;

  /** Ends the agent. Tasks that were running report nothing more, so that they can be continued. */
  dispose(): Promise<void>;
}
