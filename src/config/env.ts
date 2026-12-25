import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { AGENTS } from '../adapters/index.js';
import { parseCardDensity, type CardDensity } from '../card/density.js';

export type LarkTenant = 'feishu' | 'lark';
import { isPermissionPolicy, type PermissionPolicy } from '../bot/permission-policy-store.js';
export type NotificationDefault = 'off' | 'completed' | 'all';

export interface RuntimeEnv {
  home: string;
  tenant: LarkTenant;
  appId: string | undefined;
  appSecret: string | undefined;
  workspace: string | undefined;
  /** Executables of agents that are not on PATH under their usual name, by the id of the agent. */
  agentCommands: Readonly<Record<string, string>>;
  runTimeoutMs: number;
  stopGraceMs: number;
  /** Also answer allowlisted users who do not mention the bot in groups that belong to no project. */
  groupNoAt: boolean;
  /** Maximum consecutive bot @ handoffs observed by one instance before it stops. */
  botHandoffMax: number;
  /** Max agent runs allowed concurrently per scope (default 2). */
  scopeConcurrency: number;
  /** Default proactive notification policy for scopes without an override. */
  notificationDefault: NotificationDefault;
  /** Whether high-risk actions wait for an approved plan (LARK_BOT_PLAN_GATE=off turns it off). */
  planGate: boolean;
  /** Permission policy for conversations without their own setting. */
  permissionDefault: PermissionPolicy;
  /** Live messages kept per scope + workspace before overflow is archived (default 40). */
  retentionMsgs: number;
  /** Max archives retained per scope + workspace before pruning (default 50, 0 disables). */
  archiveMax: number;
  /** Archives older than this many days are pruned (default 90, 0 disables). */
  archiveMaxAgeDays: number;
  accessDefaultDeny: boolean;
  eventFreshnessMs: number;
  /** Bridge engine heartbeat interval (guardian liveness signal), default 5000. */
  heartbeatMs: number;
  /** Guardian disabled switch (LARK_BOT_GUARDIAN_DISABLED=1 keeps it stopped). */
  guardianDisabled: boolean;
  /** Profile of the bot the guardian watches / relaunches (default `default`). */
  guardianProfile: string;
  /** Guardian watchdog poll interval, default 2000. */
  guardianPollMs: number;
  /** Heartbeat staleness threshold before takeover, default 15000. */
  guardianStaleMs: number;
  /**
   * When the bot's process is alive but its heartbeat has been stale for
   * longer than this, treat the engine as dead and take over (default 120000).
   */
  guardianEngineDeadMs: number;
  /** A safe-mode task that stays silent this long is stopped, default 10 minutes. */
  guardianSafeTimeoutMs: number;
  /** Card density of safe-mode tasks, default `detailed`. */
  guardianCardDensity: CardDensity;
  /** Push a Feishu update notification when a newer version is found (LARK_BOT_UPGRADE_NOTIFY=1; default off, log-only). */
  upgradeNotify: boolean;
  /** Chat to receive update notifications (LARK_BOT_UPGRADE_NOTIFY_CHAT); required for `upgradeNotify`. */
  upgradeNotifyChat: string | undefined;
  /** How often the bridge checks for a newer version (LARK_BOT_UPGRADE_CHECK_INTERVAL_MS, default 6h; 0 disables). */
  upgradeCheckIntervalMs: number;
  /** SDK liveness ping timeout (s) before a stuck WebSocket is reconnected, default 30. */
  channelPingTimeoutSec: number;
  /** App-level keepalive watchdog for the Feishu channel, default true. */
  channelKeepalive: boolean;
  /** App-level keepalive watchdog probe interval (ms), default 15000. */
  channelKeepaliveMs: number;
  /** Channel health poll cadence (ms), default 5000. */
  channelHealthPollMs: number;
}

const DEFAULTS = {
  tenant: 'feishu' as const,
  runTimeoutMs: 300_000,
  stopGraceMs: 5_000,
  botHandoffMax: 6,
  scopeConcurrency: 2,
  retentionMsgs: 40,
  archiveMax: 50,
  archiveMaxAgeDays: 90,
  eventFreshnessMs: 600_000,
  heartbeatMs: 5_000,
  guardianProfile: 'default',
  guardianPollMs: 2_000,
  guardianStaleMs: 15_000,
  guardianEngineDeadMs: 120_000,
  guardianSafeTimeoutMs: 10 * 60_000,
  upgradeNotify: false,
  upgradeCheckIntervalMs: 6 * 60 * 60_000,
  channelPingTimeoutSec: 30,
  channelKeepalive: true,
  channelKeepaliveMs: 15_000,
  channelHealthPollMs: 5_000,
};

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function parseTenant(value: string | undefined): LarkTenant {
  const tenant = nonEmpty(value) ?? DEFAULTS.tenant;
  if (tenant !== 'feishu' && tenant !== 'lark') {
    throw new Error(`LARK_BOT_TENANT must be "feishu" or "lark", got "${tenant}"`);
  }
  return tenant;
}

function parsePermissionDefault(value: string | undefined): PermissionPolicy {
  const policy = nonEmpty(value) ?? 'ask';
  if (!isPermissionPolicy(policy)) {
    throw new Error(`LARK_BOT_PERMISSION_DEFAULT must be "ask", "allow", "deny" or "bypass", got "${policy}"`);
  }
  return policy;
}

function parseNotificationDefault(value: string | undefined): NotificationDefault {
  const mode = nonEmpty(value) ?? 'off';
  if (mode !== 'off' && mode !== 'completed' && mode !== 'all') {
    throw new Error(
      `LARK_BOT_NOTIFICATION_DEFAULT must be "off", "completed" or "all", got "${mode}"`,
    );
  }
  return mode;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  const raw = value?.trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === '1' || raw === 'true' || raw === 'yes') return true;
  if (raw === '0' || raw === 'false' || raw === 'no') return false;
  return fallback;
}

function parseNonNegativeInt(value: string | undefined, fallback: number, name: string): number {
  const raw = value?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${name} must be a non-negative integer, got "${raw}"`);
  }
  return parsed;
}

function parsePositiveInt(value: string | undefined, fallback: number, name: string): number {
  const raw = value?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return parsed;
}

function parseIntAtLeast(
  value: string | undefined,
  fallback: number,
  minimum: number,
  name: string,
): number {
  const raw = value?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new Error(`${name} must be an integer >= ${minimum}, got "${raw}"`);
  }
  return parsed;
}

/** `LARK_BOT_<AGENT>_COMMAND`, such as `LARK_BOT_OPENCODE_COMMAND`. */
function agentCommands(source: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(AGENTS.flatMap(({ id }) => {
    const command = nonEmpty(source[`LARK_BOT_${id.toUpperCase()}_COMMAND`]);
    return command === undefined ? [] : [[id, command]];
  }));
}

export function loadRuntimeEnv(
  source: NodeJS.ProcessEnv = process.env,
): RuntimeEnv {
  const homeOverride = nonEmpty(source.LARK_BOT_HOME);
  const workspace = nonEmpty(source.LARK_BOT_WORKSPACE);
  const home = homeOverride ? resolve(homeOverride) : join(homedir(), '.lark-bot');

  return {
    home,
    tenant: parseTenant(source.LARK_BOT_TENANT),
    appId: nonEmpty(source.LARK_BOT_APP_ID),
    appSecret: nonEmpty(source.LARK_BOT_APP_SECRET),
    workspace: workspace ? resolve(workspace) : undefined,
    agentCommands: agentCommands(source),
    runTimeoutMs: parseNonNegativeInt(
      source.LARK_BOT_RUN_TIMEOUT_MS,
      DEFAULTS.runTimeoutMs,
      'LARK_BOT_RUN_TIMEOUT_MS',
    ),
    stopGraceMs: parseNonNegativeInt(
      source.LARK_BOT_STOP_GRACE_MS,
      DEFAULTS.stopGraceMs,
      'LARK_BOT_STOP_GRACE_MS',
    ),
    groupNoAt: parseBoolean(source.LARK_BOT_GROUP_NO_AT, false),
    botHandoffMax: parseIntAtLeast(
      source.LARK_BOT_BOT_HANDOFF_MAX,
      DEFAULTS.botHandoffMax,
      2,
      'LARK_BOT_BOT_HANDOFF_MAX',
    ),
    scopeConcurrency: parsePositiveInt(
      source.LARK_BOT_SCOPE_CONCURRENCY,
      DEFAULTS.scopeConcurrency,
      'LARK_BOT_SCOPE_CONCURRENCY',
    ),
    notificationDefault: parseNotificationDefault(source.LARK_BOT_NOTIFICATION_DEFAULT),
    planGate: source.LARK_BOT_PLAN_GATE?.trim().toLowerCase() !== 'off',
    permissionDefault: parsePermissionDefault(source.LARK_BOT_PERMISSION_DEFAULT),
    retentionMsgs: parseNonNegativeInt(
      source.LARK_BOT_RETENTION_MSGS,
      DEFAULTS.retentionMsgs,
      'LARK_BOT_RETENTION_MSGS',
    ),
    archiveMax: parseNonNegativeInt(
      source.LARK_BOT_ARCHIVE_MAX,
      DEFAULTS.archiveMax,
      'LARK_BOT_ARCHIVE_MAX',
    ),
    archiveMaxAgeDays: parseNonNegativeInt(
      source.LARK_BOT_ARCHIVE_MAX_AGE_DAYS,
      DEFAULTS.archiveMaxAgeDays,
      'LARK_BOT_ARCHIVE_MAX_AGE_DAYS',
    ),
    accessDefaultDeny: parseBoolean(source.LARK_BOT_ACCESS_DEFAULT_DENY, false),
    eventFreshnessMs: parseNonNegativeInt(
      source.LARK_BOT_EVENT_FRESHNESS_MS,
      DEFAULTS.eventFreshnessMs,
      'LARK_BOT_EVENT_FRESHNESS_MS',
    ),
    heartbeatMs: parsePositiveInt(
      source.LARK_BOT_HEARTBEAT_MS,
      DEFAULTS.heartbeatMs,
      'LARK_BOT_HEARTBEAT_MS',
    ),
    guardianDisabled: parseBoolean(source.LARK_BOT_GUARDIAN_DISABLED, false),
    guardianProfile: nonEmpty(source.LARK_BOT_GUARDIAN_PROFILE) ?? DEFAULTS.guardianProfile,
    guardianPollMs: parsePositiveInt(
      source.LARK_BOT_GUARDIAN_POLL_MS,
      DEFAULTS.guardianPollMs,
      'LARK_BOT_GUARDIAN_POLL_MS',
    ),
    guardianStaleMs: parsePositiveInt(
      source.LARK_BOT_GUARDIAN_STALE_MS,
      DEFAULTS.guardianStaleMs,
      'LARK_BOT_GUARDIAN_STALE_MS',
    ),
    guardianEngineDeadMs: parsePositiveInt(
      source.LARK_BOT_GUARDIAN_ENGINE_DEAD_MS,
      DEFAULTS.guardianEngineDeadMs,
      'LARK_BOT_GUARDIAN_ENGINE_DEAD_MS',
    ),
    guardianSafeTimeoutMs: parsePositiveInt(
      source.LARK_BOT_GUARDIAN_SAFE_TIMEOUT_MS,
      DEFAULTS.guardianSafeTimeoutMs,
      'LARK_BOT_GUARDIAN_SAFE_TIMEOUT_MS',
    ),
    guardianCardDensity: parseCardDensity(source.LARK_BOT_GUARDIAN_CARD_DENSITY) ?? 'detailed',
    upgradeNotify: parseBoolean(source.LARK_BOT_UPGRADE_NOTIFY, false),
    upgradeNotifyChat: nonEmpty(source.LARK_BOT_UPGRADE_NOTIFY_CHAT),
    upgradeCheckIntervalMs: parseNonNegativeInt(
      source.LARK_BOT_UPGRADE_CHECK_INTERVAL_MS,
      DEFAULTS.upgradeCheckIntervalMs,
      'LARK_BOT_UPGRADE_CHECK_INTERVAL_MS',
    ),
    channelPingTimeoutSec: parsePositiveInt(
      source.LARK_BOT_CHANNEL_PING_TIMEOUT_SEC,
      DEFAULTS.channelPingTimeoutSec,
      'LARK_BOT_CHANNEL_PING_TIMEOUT_SEC',
    ),
    channelKeepalive: parseBoolean(source.LARK_BOT_CHANNEL_KEEPALIVE, DEFAULTS.channelKeepalive),
    channelKeepaliveMs: parsePositiveInt(
      source.LARK_BOT_CHANNEL_KEEPALIVE_MS,
      DEFAULTS.channelKeepaliveMs,
      'LARK_BOT_CHANNEL_KEEPALIVE_MS',
    ),
    channelHealthPollMs: parsePositiveInt(
      source.LARK_BOT_CHANNEL_HEALTH_POLL_MS,
      DEFAULTS.channelHealthPollMs,
      'LARK_BOT_CHANNEL_HEALTH_POLL_MS',
    ),
  };
}
