import type { ToolRisk } from '../types.js';
import type { SdkPromptContentBlock } from '@deepseek-ai/dsh-sdk-protocol';

/**
 * Wire names shared by the bridge client and the in-runtime server extension.
 * Kept free of runtime imports so both sides can load it.
 */
export const LARK_STEER = 'lark/steer';
/** Take back a steered message that the model has not read yet. */
export const LARK_WITHDRAW = 'lark/withdraw';
export const LARK_INTERRUPT = 'lark/interrupt';
/** Switch one session between its normal permission preset and unrestricted access. */
export const LARK_PERMISSION = 'lark/permission';
/** Move one session to another model from its next step on. */
export const LARK_MODEL = 'lark/model';
/** Keep a goal from starting its next round, also while no turn is running. */
export const LARK_PAUSE_GOAL = 'lark/pause-goal';
/** Give the model the tools of the bot; the address travels here because commands could read an environment variable. */
export const LARK_TOOLS = 'lark/tools';
/** From dsh to the bot: may this tool run? */
export const LARK_APPROVAL = 'lark/approval';
export const LARK_ASSISTANT_STREAM = 'lark.assistant-stream';
export const LARK_CONTEXT_USAGE = 'lark.context-usage';

/** Marks a call of one of the bot's tools with the dsh session it comes from. */
export const SESSION_META = 'lark-bot/session';

export interface LarkApprovalRequest {
  sessionId: string;
  toolName: string;
  callId?: string;
  toolInput?: unknown;
  /** Absent when dsh itself wants a person to decide. */
  risk?: ToolRisk;
  reason?: string;
}

export interface LarkContextUsage {
  sessionId: string;
  usedTokens: number;
  contextWindow: number;
}

export interface LarkSteerRequest {
  sessionId: string;
  contentBlocks: SdkPromptContentBlock[];
  /** Subagents still work for this session, so the message may start it while it waits for them. */
  wake: boolean;
}

export interface LarkSteerResult {
  accepted: boolean;
  messageId?: string;
}

export interface LarkWithdrawResult {
  /** False when the model has read the message already. */
  withdrawn: boolean;
}

export interface LarkInterruptResult {
  interrupted: boolean;
}

export interface LarkPauseGoalResult {
  paused: boolean;
}

export interface LarkModelResult {
  /** False when this process has no such session or provider. */
  selected: boolean;
}

/** Which providers and models dsh can use right now; answered without opening a session. */
export const LARK_MODELS = 'lark/models';

/** Where a provider is configured to connect; dsh's own directory does not repeat it. */
export interface LarkEndpoint {
  baseURL?: string;
  api?: string;
  /** Name of the credential, never its value. */
  apiKeyEnv?: string;
}

export interface LarkModelsRequest {
  /** Configured pi-ai providers by id. */
  endpoints: Record<string, LarkEndpoint>;
  /** Only ask this endpoint, which is not configured yet. */
  probe?: LarkEndpoint;
}

export interface LarkModel {
  id: string;
  /** The provider offers it, but dsh serves it only once its configuration lists it. */
  unserved?: true;
}

export interface LarkProvider {
  id: string;
  name: string;
  /** Empty while the provider has no credential. */
  models: LarkModel[];
  /** Why the provider's own list could not be read; `models` is then what dsh knows. */
  error?: string;
}

export interface LarkModelsResult {
  providers: LarkProvider[];
  /** Providers dsh ships that need nothing but an API key. */
  available: Array<{ id: string; name: string }>;
}
