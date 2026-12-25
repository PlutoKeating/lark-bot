import { randomUUID } from 'node:crypto';
import {
  type CardActionEvent,
  type CardActionResponse,
  type LarkChannel,
  type NormalizedMessage,
} from '@larksuite/channel';
import { AGENTS } from '../adapters/index.js';
import type {
  AgentAdapter,
  AgentDefinition,
  AgentSafeMode,
  ApprovalDecision,
  ApprovalRequest,
} from '../adapters/types.js';
import { AgentChoices } from '../agents/choices.js';
import { ApprovalRegistry } from '../bot/approvals.js';
import { renderApprovalCard } from '../card/approval-card.js';
import type { CardDensity } from '../card/density.js';
import { formatDuration } from '../card/process-card.js';
import { approvalSettledText, settleCard, type LocalizedText } from '../card/settled-card.js';
import type { TaskContext } from '../card/task-context.js';
import { IdleWatchdog } from '../bridge/run-flow.js';
import { RunPresenter } from '../bridge/run-presenter.js';
import { answerCardActions, toast } from '../bridge/card-callbacks.js';
import { adaptLarkChannel } from '../bridge/lark-channel.js';
import { redactSecrets, truncateUtf8Safe } from '../config/security.js';
import { resolveAppPaths, type AppPaths } from '../config/app-paths.js';
import type { RuntimeEnv } from '../config/env.js';
import { restartInstalledProfileService } from '../service/integration.js';
import { ConfigStore, type ProfileConfig } from '../config/profile-store.js';
import { isEventFresh } from '../config/security.js';
import { openLarkChannel } from '../bridge/sdk-channel.js';
import { log } from '../core/logger.js';
import {
  parseGuardianCommand,
  SAFEMODE_HELP,
  SAFEMODE_HELP_EN,
} from './control.js';
import { bilingualMarkdown } from '../card/i18n.js';
import type { GuardianControlKind } from './control.js';
import {
  isHeartbeatFresh,
  readHeartbeat,
  heartbeatAgeMs,
  type HeartbeatChannelSnapshot,
} from './heartbeat.js';
import { resolveGuardianCliEntry } from './install.js';
import {
  findProfileProcess,
  spawnDetached,
  type DetachedSpawn,
  type ProfileProcess,
} from './process.js';
import {
  guardianStatePath,
  loadGuardianState,
  newGuardianState,
  saveGuardianState,
  type GuardianState,
} from './state.js';

/**
 * Safety-net guardian service.
 *
 * A minimal process independent of the bot that:
 *  1. stays silent (no Feishu connection) while the bot is up (fresh
 *     heartbeat or live `lark-bot start --profile <name>` process);
 *  2. after the bot has been observed up once, takes over the Feishu
 *     channel when it goes down and accepts control signals (`/safemode`
 *     family);
 *  3. on `/safemode`, starts an agent reduced to its own core (no
 *     third-party plugins; each agent knows how, see `AgentSafeMode`) and
 *     proxies a restricted conversation to it for self-healing;
 *  4. on `/safemode exit`, relaunches the bot, disconnects and hands the
 *     channel back.
 */

export interface GuardianServiceOptions {
  stateFile: string;
  configFile: string;
  heartbeatFile: string;
  paths: AppPaths;
  /** The CLI that starts the bot. */
  cliEntry: string;
  env?: NodeJS.ProcessEnv;
  profile: string;
  pollMs?: number;
  staleMs?: number;
  /** Live-process grace: heartbeat stale this long means the engine is dead. */
  engineDeadMs?: number;
  /** Cooldown between relaunch attempts (default 60s). */
  relaunchCooldownMs?: number;
  /** How long to wait for a relaunched bot to come up before giving up and taking over (default 15s). */
  relaunchReadyTimeoutMs?: number;
  /** Consecutive polls the bot must be down before taking over (flap guard). */
  takeoverGracePolls?: number;
  /** Delay between the `/safemode exit` reply and channel disconnect (ms). */
  sendDelayMs?: number;
  now?: () => number;
  createChannel?: typeof openLarkChannel;
  /** Every agent that may help in safe mode. */
  agents?: readonly AgentDefinition[];
  /** Executables of agents that are not on PATH under their usual name, by the id of the agent. */
  agentCommands?: Readonly<Record<string, string>>;
  findProcess?: (profile: string) => Promise<ProfileProcess | undefined>;
  spawnDetachedFn?: typeof spawnDetached;
  restartManagedServiceFn?: typeof restartInstalledProfileService;
  /** Safe-mode task wall-clock timeout before the run is stopped. */
  safeTimeoutMs?: number;
  /** Card density used for safe-mode run cards. */
  safeDensity?: CardDensity;
  saveState?: (state: GuardianState) => Promise<void>;
  logger?: Pick<typeof log, 'info' | 'warn' | 'fail'>;
}

export interface GuardianSnapshot {
  mode: GuardianState['mode'];
  profile: string;
  profileSeenUp: boolean;
  engineUp: boolean;
  heartbeatAgeMs: number | undefined;
  channelConnected: boolean;
  /** Engine-heartbeat channel readiness; undefined when not reported. */
  channelState: string | undefined;
  /** Name of the agent that answers in safe mode. */
  safeAgent: string | undefined;
  safeRuns: number;
  pid: number;
  relaunchedPid: number | undefined;
  updatedAt: string;
}

interface TranscriptEntry {
  role: 'user' | 'assistant';
  content: string;
}

const MAX_TRANSCRIPT_ENTRIES = 30;
const SAFE_RUN_TIMEOUT_MS = 10 * 60_000;
const SAFE_START_TIMEOUT_MS = 3 * 60_000;
const RELAUNCH_COOLDOWN_MS = 60_000;
const RELAUNCH_READY_TIMEOUT_MS = 15_000;

interface SafeAgent {
  definition: AgentDefinition;
  safeMode: AgentSafeMode;
}

interface SafeEngine {
  id: string;
  name: string;
  adapter: Pick<AgentAdapter, 'run' | 'dispose'>;
}

interface SafeRun {
  stop: () => Promise<void>;
  startedAt: number;
}

export class GuardianService {
  private readonly options: Required<
    Pick<
      GuardianServiceOptions,
      | 'stateFile'
      | 'configFile'
      | 'heartbeatFile'
      | 'paths'
      | 'cliEntry'
      | 'profile'
      | 'agents'
      | 'agentCommands'
      | 'pollMs'
      | 'staleMs'
      | 'engineDeadMs'
      | 'relaunchCooldownMs'
      | 'relaunchReadyTimeoutMs'
      | 'takeoverGracePolls'
      | 'sendDelayMs'
      | 'safeTimeoutMs'
      | 'safeDensity'
    >
  > &
    Pick<
      GuardianServiceOptions,
      | 'env'
      | 'createChannel'
      | 'findProcess'
      | 'spawnDetachedFn'
      | 'restartManagedServiceFn'
      | 'saveState'
      | 'logger'
      | 'now'
    >;

  private state: GuardianState;
  private channel: LarkChannel | undefined;
  private safeEngine: SafeEngine | undefined;
  private readonly safeRuns = new Map<string, SafeRun>();
  private readonly sessionIds = new Map<string, string>();
  private readonly transcripts = new Map<string, TranscriptEntry[]>();
  private downStreak = 0;
  private lastRelaunchAt: number | undefined;
  private relaunchPending = false;
  private relaunchStartedAt: number | undefined;
  private lastHeartbeatFreshAt: number | undefined;
  private watchingSince: number | undefined;
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  private currentTick: Promise<void> | undefined;
  private stopped = false;
  private choices: AgentChoices | undefined;
  private config: ProfileConfig | undefined;
  private readonly eventFreshnessMs: number;
  private readonly activeMessages = new Set<Promise<unknown>>();
  private readonly approvals = new ApprovalRegistry();

  constructor(options: GuardianServiceOptions) {
    this.options = {
      pollMs: options.pollMs ?? 2_000,
      staleMs: options.staleMs ?? 15_000,
      engineDeadMs: options.engineDeadMs ?? 120_000,
      relaunchCooldownMs: options.relaunchCooldownMs ?? RELAUNCH_COOLDOWN_MS,
      relaunchReadyTimeoutMs: options.relaunchReadyTimeoutMs ?? RELAUNCH_READY_TIMEOUT_MS,
      takeoverGracePolls: options.takeoverGracePolls ?? 2,
      sendDelayMs: options.sendDelayMs ?? 600,
      safeTimeoutMs: options.safeTimeoutMs ?? SAFE_RUN_TIMEOUT_MS,
      safeDensity: options.safeDensity ?? 'detailed',
      stateFile: options.stateFile,
      configFile: options.configFile,
      heartbeatFile: options.heartbeatFile,
      paths: options.paths,
      cliEntry: options.cliEntry,
      profile: options.profile,
      agents: options.agents ?? AGENTS,
      agentCommands: options.agentCommands ?? {},
      ...defined({
        env: options.env,
        createChannel: options.createChannel,
        findProcess: options.findProcess,
        spawnDetachedFn: options.spawnDetachedFn,
        restartManagedServiceFn: options.restartManagedServiceFn,
        saveState: options.saveState,
        logger: options.logger,
        now: options.now,
      }),
    };
    this.state = newGuardianState(options.profile);
    this.eventFreshnessMs = parseFreshness(this.options.env?.LARK_BOT_EVENT_FRESHNESS_MS);
  }

  async start(): Promise<void> {
    // The state file is authoritative once written; adopt it so the guardian
    // keeps monitoring the profile it was installed for.
    this.state = await loadGuardianState(this.options.stateFile, this.state);
    await this.loadContext();
    await this.save();
    await this.tick();
    this.timer = setInterval(() => {
      if (!this.ticking) this.currentTick = this.tick();
    }, this.options.pollMs);
    this.timer.unref?.();
    this.log().info('guardian', 'started', {
      profile: this.state.profile,
      mode: this.state.mode,
      pollMs: this.options.pollMs,
    });
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    // It may be about to take over the channel.
    await this.currentTick;
    await this.stopAllSafeRuns();
    this.sessionIds.clear();
    await Promise.allSettled([...this.activeMessages]);
    await this.disconnectChannel();
    await this.disposeSafeEngine();
    this.log().info('guardian', 'stopped', {});
  }

  snapshot(): GuardianSnapshot {
    return {
      mode: this.state.mode,
      profile: this.state.profile,
      profileSeenUp: this.state.profileSeenUp,
      engineUp: this.engineUp,
      heartbeatAgeMs: this.lastHeartbeatAgeMs,
      channelConnected: this.channel !== undefined,
      channelState: this.lastHeartbeatChannel?.state,
      safeAgent: this.safeEngine?.name,
      safeRuns: this.safeRuns.size,
      pid: process.pid,
      relaunchedPid: this.state.relaunchedPid,
      updatedAt: this.state.updatedAt,
    };
  }

  private engineUp = false;
  private lastHeartbeatAgeMs: number | undefined;
  private lastHeartbeatChannel: HeartbeatChannelSnapshot | undefined;
  /** When the engine reported a non-ready channel while its heartbeat was fresh. */
  private channelUnhealthySinceMs: number | undefined;

  private log() {
    return this.options.logger ?? log;
  }

  private async loadContext(): Promise<void> {
    const store = new ConfigStore(this.options.configFile);
    await store.load();
    this.config = store.getProfile(this.state.profile);
    this.choices = new AgentChoices(this.options.paths.profilePath(this.state.profile, 'agents.json'));
    await this.choices.load();
  }

  private async save(): Promise<void> {
    if (this.options.saveState) {
      await this.options.saveState(this.state);
      return;
    }
    await saveGuardianState(this.options.stateFile, this.state);
  }

  private async setMode(mode: GuardianState['mode']): Promise<void> {
    if (this.state.mode === mode) return;
    this.state.mode = mode;
    await this.save();
  }

  private async setSeenUp(): Promise<void> {
    if (this.state.profileSeenUp) return;
    this.state.profileSeenUp = true;
    await this.save();
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.ticking) return;
    this.ticking = true;
    try {
      const heartbeat = await readHeartbeat(this.options.heartbeatFile);
      const now = (this.options.now ?? Date.now)();
      const heartbeatFresh = isHeartbeatFresh(heartbeat, this.options.staleMs, now);
      this.lastHeartbeatAgeMs = heartbeat ? heartbeatAgeMs(heartbeat, now) : undefined;
      this.lastHeartbeatChannel = heartbeat?.channel;
      this.watchingSince ??= now;
      if (heartbeatFresh) this.lastHeartbeatFreshAt = now;
      // The engine heartbeat is still fresh but the embedded channel
      // snapshot is not ready — that is a half-open / degraded WebSocket. Do NOT
      // preempt the channel (single-consumer fencing): the engine's own watchdog
      // will reconnect or (on unrecoverable) exit, which then lets the guardian
      // take over. Here we only surface the condition and log a transition once.
      const channelSnapshot = this.lastHeartbeatChannel;
      const channelUnhealthy =
        heartbeatFresh &&
        channelSnapshot !== undefined &&
        channelSnapshot.ready === false;
      if (channelUnhealthy) {
        if (this.channelUnhealthySinceMs === undefined) {
          this.channelUnhealthySinceMs = now;
          this.log().warn('guardian', 'channel-unhealthy', {
            profile: this.state.profile,
            state: channelSnapshot.state,
            generation: channelSnapshot.generation,
            reconnectAttempts: channelSnapshot.reconnectAttempts,
            lastError: channelSnapshot.lastError,
          });
        }
      } else {
        this.channelUnhealthySinceMs = undefined;
      }
      const processFound = await (this.options.findProcess ?? findProfileProcess)(
        this.state.profile,
      );
      const processAlive = processFound !== undefined;
      // A heartbeat file that was already stale when the guardian started counts
      // from then: the engine may have failed before it could beat once.
      const lastSignOfLife = this.lastHeartbeatFreshAt ??
        (heartbeat ? this.watchingSince : undefined);
      const engineDead =
        lastSignOfLife !== undefined && now - lastSignOfLife > this.options.engineDeadMs;
      // A live process alone does not mean the channel is owned: if the bridge
      // engine's heartbeat has been stale long enough, the engine is dead even
      // though its process survives — take over so the rescue entrance
      // stays reachable.
      const up = heartbeatFresh || (processAlive && !engineDead);
      this.engineUp = up;

      if (up) {
        this.downStreak = 0;
        if (this.relaunchPending || this.state.relaunchedPid !== undefined) {
          this.relaunchPending = false;
          this.relaunchStartedAt = undefined;
          this.state.relaunchedPid = undefined;
          await this.save();
          this.log().info('guardian', 'bridge-relaunch-ready', {
            profile: this.state.profile,
          });
        }
        await this.setSeenUp();
        if (this.state.mode !== 'standby' || this.channel !== undefined) {
          // The bot came back (or the user started it manually):
          // release the Feishu channel and leave safe mode immediately.
          await this.stopAllSafeRuns();
          this.sessionIds.clear();
          await this.disconnectChannel();
          this.transcripts.clear();
          await this.disposeSafeEngine();
          await this.setMode('standby');
        }
        return;
      }

      // The bot is down.
      if (!this.state.profileSeenUp) return; // never observed up: stay silent
      this.downStreak += 1;
      if (this.downStreak < this.options.takeoverGracePolls) return;
      // Auto-relaunch lifecycle: after a relaunch, wait for the bridge to come
      // up (fresh heartbeat or a live profile process) within a bounded
      // readiness window. While pending, neither take over the Feishu channel
      // (avoids a brief double connection) nor spawn again (cooldown).
      if (this.relaunchPending) {
        const ready =
          heartbeatFresh ||
          (await (this.options.findProcess ?? findProfileProcess)(
            this.state.profile,
          )) !== undefined;
        if (ready) {
          this.relaunchPending = false;
          this.relaunchStartedAt = undefined;
          this.log().info('guardian', 'bridge-relaunch-ready', {
            profile: this.state.profile,
          });
          // The profile is coming up on its own: the next tick's `up` check
          // will release the channel; do not take over now.
          return;
        }
        if (now - (this.relaunchStartedAt ?? now) > this.options.relaunchReadyTimeoutMs) {
          this.relaunchPending = false;
          this.relaunchStartedAt = undefined;
          this.state.relaunchedPid = undefined;
          await this.save();
          this.log().fail('guardian', new Error('bridge relaunch did not come up within the readiness window'), {
            profile: this.state.profile,
          });
        } else {
          // Still giving the relaunch a chance to boot.
          return;
        }
      }
      let relaunchedNow = false;
      try {
        if (
          this.lastRelaunchAt === undefined ||
          now - this.lastRelaunchAt > this.options.relaunchCooldownMs
        ) {
          // Re-check immediately before spawning so a profile that came back
          // between this tick's process check and the spawn is never
          // double-launched.
          const stillDown = await (this.options.findProcess ?? findProfileProcess)(
            this.state.profile,
          );
          if (stillDown === undefined) {
            const relaunched = await this.relaunchBot();
            if (relaunched.started) {
              this.state.relaunchedPid = relaunched.pid;
              this.lastRelaunchAt = now;
              this.relaunchPending = true;
              this.relaunchStartedAt = now;
              relaunchedNow = true;
              await this.save();
              this.log().info('guardian', 'bridge-relaunched', {
                ...(relaunched.pid ? { pid: relaunched.pid } : {}),
                managedService: relaunched.managedService,
                profile: this.state.profile,
              });
            }
          } else {
            this.log().warn('guardian', 'bridge-relaunch-skipped', {
              profile: this.state.profile,
              pid: stillDown.pid,
            });
          }
        }
      } catch (error) {
        this.log().fail('guardian', error);
      }
      // After a fresh relaunch, give the bridge time to come up before taking
      // over the Feishu channel (avoids a brief double connection).
      if (!relaunchedNow) await this.ensureChannel();
    } catch (error) {
      this.log().fail('guardian', error);
    } finally {
      this.ticking = false;
    }
  }

  private async ensureChannel(): Promise<void> {
    if (this.channel !== undefined) return;
    // The bot may have learnt its administrator or model after the guardian started.
    const config = await this.reloadConfig();
    if (!config) {
      this.log().warn('guardian', 'no-bridge-profile', {
        profile: this.state.profile,
      });
      return;
    }
    const create = this.options.createChannel ?? openLarkChannel;
    const channel = create({
      appId: config.accounts.appId,
      appSecret: config.accounts.appSecret,
      domain:
        config.tenant === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn',
      source: 'lark-bot-guardian',
      policy: {
        dmMode: config.access.allowedUsers.length ? 'allowlist' : 'open',
        requireMention: true,
        respondToMentionAll: false,
        ...(config.access.allowedUsers.length
          ? { dmAllowlist: config.access.allowedUsers }
          : {}),
        ...(config.access.allowedChats.length
          ? { groupAllowlist: config.access.allowedChats }
          : {}),
      },
      safety: {
        chatQueue: { enabled: false },
      },
      outbound: {
        streamThrottleMs: 400,
      },
      includeRawEvent: true,
      resolveChatMode: true,
      handshakeTimeoutMs: 8_000,
      httpTimeoutMs: 30_000,
      respectProxyEnv: true,
    });

    const answerCardAction = answerCardActions(channel);
    channel.on({
      message: (msg) => this.track(this.handleMessage(msg)),
      cardAction: (event) => answerCardAction(event.messageId, () => this.track(this.handleCardAction(event))),
      error: (error) => {
        this.log().fail('guardian-channel', error);
      },
      reconnecting: () => {
        this.log().warn('guardian-channel', 'reconnecting', {});
      },
      reconnected: () => {
        this.log().info('guardian-channel', 'reconnected', {});
      },
    });

    try {
      await channel.connect();
      this.channel = channel;
      // Keep `safe` (restart mid-safe-mode); otherwise mark takeover.
      if (this.state.mode !== 'safe') await this.setMode('takeover');
      this.log().info('guardian', 'channel-taken-over', {
        profile: this.state.profile,
      });
    } catch (error) {
      this.log().fail('guardian-channel', error);
    }
  }

  private async relaunchBot(): Promise<{
    started: boolean;
    pid: number | undefined;
    managedService: boolean;
    suppressed: boolean;
    serviceInstalled: boolean;
  }> {
    const managed = await (
      this.options.restartManagedServiceFn ?? restartInstalledProfileService
    )(this.state.profile, {
      ...(this.options.env ? { env: this.options.env } : {}),
    });
    if (managed.installed || managed.suppressed) {
      return {
        started: managed.restarted,
        pid: undefined,
        managedService: true,
        suppressed: managed.suppressed === true,
        serviceInstalled: managed.installed,
      };
    }
    const spawn = this.options.spawnDetachedFn ?? spawnDetached;
    const spawned: DetachedSpawn = spawn(process.execPath, [this.options.cliEntry, 'start', '--profile', this.state.profile]);
    return {
      started: spawned.pid !== undefined,
      pid: spawned.pid,
      managedService: false,
      suppressed: false,
      serviceInstalled: false,
    };
  }

  private async reloadConfig(): Promise<ProfileConfig | undefined> {
    await this.loadContext();
    return this.config;
  }

  private async disconnectChannel(): Promise<void> {
    const channel = this.channel;
    this.channel = undefined;
    if (!channel) return;
    try {
      await channel.disconnect();
    } catch (error) {
      this.log().fail('guardian-channel', error);
    }
    if (this.state.mode !== 'standby') {
      await this.setMode('standby');
    }
  }

  private scopeFor(msg: NormalizedMessage): string {
    if (msg.chatMode === 'topic' && msg.threadId) return `${msg.chatId}:${msg.threadId}`;
    return msg.chatId;
  }

  private controls(userId: string): boolean {
    const access = this.config?.access;
    if (!access) return false;
    const controllers = access.admins.length > 0 ? access.admins : access.allowedUsers;
    return controllers.includes(userId);
  }

  private async sendMarkdown(
    chatId: string,
    text: LocalizedText,
    replyTo?: string,
  ): Promise<void> {
    if (!this.channel) return;
    try {
      await this.channel.send(
        chatId,
        { markdown: bilingualMarkdown(text.zh, text.en) },
        replyTo ? { replyTo } : undefined,
      );
    } catch (error) {
      this.log().fail('guardian-send', error);
    }
  }

  private async handleMessage(msg: NormalizedMessage): Promise<void> {
    if (!this.controls(msg.senderId)) {
      this.log().warn('guardian', 'unauthorized-message-dropped', {
        senderId: msg.senderId,
        scope: this.scopeFor(msg),
      });
      return;
    }
    if (this.eventFreshnessMs > 0 && !isEventFresh(msg.createTime, this.eventFreshnessMs)) {
      this.log().warn('guardian', 'stale-message-dropped', {
        ageMs: Date.now() - msg.createTime,
      });
      return;
    }

    const scope = this.scopeFor(msg);
    const control = parseGuardianCommand(msg.content);
    if (control) {
      await this.handleControl(control.kind, msg);
      return;
    }

    if (this.state.mode === 'safe') {
      await this.runSafeTask(scope, msg);
      return;
    }

    await this.sendMarkdown(
      msg.chatId,
      lines([
        '机器人没有在运行，守护进程已接管飞书通道。',
        '',
        '发送 `/safemode` 进入仅核心安全模式（agent 只带自身核心，不加载任何第三方插件），',
        '或发送 `/safemode status` 查看状态。',
      ],
      [
        'The bot is not running; the guardian has taken over the Feishu/Lark channel.',
        '',
        'Send `/safemode` to enter core-only safe mode (only the agent’s own core, without third-party plugins),',
        'or send `/safemode status` to view status.',
      ]),
      msg.messageId,
    );
  }

  private track<T>(promise: Promise<T>): Promise<T> {
    this.activeMessages.add(promise);
    void promise.finally(() => {
      this.activeMessages.delete(promise);
    });
    return promise;
  }

  private async handleControl(
    kind: GuardianControlKind,
    msg: NormalizedMessage,
  ): Promise<void> {
    switch (kind) {
      case 'safemode':
        await this.enterSafeMode(msg);
        return;
      case 'safemode-status':
        await this.sendStatus(msg);
        return;
      case 'safemode-plugins':
        await this.sendPluginList(msg);
        return;
      case 'safemode-exit':
        await this.exitSafeMode(msg);
        return;
      case 'safemode-stop':
        await this.handleStop(msg);
        return;
      case 'safemode-help':
        await this.sendMarkdown(msg.chatId, { zh: SAFEMODE_HELP, en: SAFEMODE_HELP_EN }, msg.messageId);
        return;
    }
  }

  private async enterSafeMode(msg: NormalizedMessage): Promise<void> {
    if (this.state.mode === 'safe' && this.safeEngine) {
      await this.sendMarkdown(
        msg.chatId,
        {
          zh: `已在安全模式中。发送普通消息与 ${this.safeEngine.name} 核心对话；\`/safemode exit\` 退出。`,
          en: `Already in safe mode. Send a normal message to the ${this.safeEngine.name} core; use \`/safemode exit\` to leave.`,
        },
        msg.messageId,
      );
      return;
    }
    await this.sendMarkdown(
      msg.chatId,
      {
        zh: '正在进入安全模式：agent 只带自身核心启动，不加载任何第三方插件…',
        en: 'Entering safe mode: starting an agent with only its own core and no third-party plugins…',
      },
      msg.messageId,
    );
    try {
      const candidates = await this.safeAgents();
      if (candidates.length === 0) {
        await this.sendMarkdown(
          msg.chatId,
          {
            zh: '这台电脑上没有找到能进入安全模式的 agent。请先确认 agent 已安装、能在终端启动。',
            en: 'No agent on this computer can enter safe mode. Confirm that an agent is installed and starts in a terminal.',
          },
          msg.messageId,
        );
        return;
      }
      const failures: string[] = [];
      for (const { definition, safeMode } of candidates) {
        try {
          const { adapter, note } = await startWithin(safeMode, SAFE_START_TIMEOUT_MS);
          this.safeEngine = { id: definition.id, name: definition.name, adapter };
          this.log().info('guardian-safe', 'engine-selected', { agent: definition.id });
          await this.setMode('safe');
          await this.sendMarkdown(msg.chatId, safeModeReady(definition.name, note), msg.messageId);
          return;
        } catch (error) {
          this.log().warn('guardian-safe', 'agent-unavailable', { agent: definition.id, error });
          failures.push(`${definition.name}: ${errorText(error)}`);
        }
      }
      const detail = ['```', redactSecrets(failures.join('\n')).slice(0, 1_500), '```'];
      await this.sendMarkdown(
        msg.chatId,
        lines(
          ['安全模式就绪检查失败（agent 核心无法启动）：', '', ...detail],
          ['Safe-mode readiness check failed (the agent core could not start):', '', ...detail],
        ),
        msg.messageId,
      );
    } catch (error) {
      await this.sendMarkdown(
        msg.chatId,
        { zh: `进入安全模式失败：${errorText(error)}`, en: `Failed to enter safe mode: ${errorText(error)}` },
        msg.messageId,
      );
    }
  }

  /** Installed agents that know a safe mode, the one people work with first. */
  private async safeAgents(): Promise<SafeAgent[]> {
    const usual = this.choices?.defaultAgent();
    const definitions = this.options.agents.toSorted((a, b) => Number(b.id === usual) - Number(a.id === usual));
    const found = await Promise.all(definitions.map(async (definition): Promise<SafeAgent[]> => {
      const options = {
        command: this.options.agentCommands[definition.id],
        stateDir: this.options.paths.agentDir(definition.id),
      };
      const safeMode = definition.safeMode?.(options);
      if (safeMode === undefined) return [];
      const adapter = definition.create(options);
      const { ok } = await adapter.checkAvailability();
      await adapter.dispose();
      return ok ? [{ definition, safeMode }] : [];
    }));
    return found.flat();
  }

  private async sendStatus(msg: NormalizedMessage): Promise<void> {
    const snapshot = this.snapshot();
    await this.sendMarkdown(
      msg.chatId,
      lines(
        [
          `模式：${snapshot.mode}`,
          `profile：${snapshot.profile}`,
          `机器人是否在线：${snapshot.engineUp ? '是' : '否'}`,
          `心跳龄：${snapshot.heartbeatAgeMs === undefined ? '无' : `${snapshot.heartbeatAgeMs}ms`}`,
          `飞书通道：${snapshot.channelConnected ? '守护已接管' : '未连接'}`,
          `安全模式 agent：${snapshot.safeAgent ?? '未就绪'}`,
          `安全模式运行中任务：${snapshot.safeRuns}`,
          `守护 pid：${snapshot.pid}`,
          `已观察过机器人运行：${snapshot.profileSeenUp ? '是' : '否'}`,
        ],
        [
          `Mode: ${snapshot.mode}`,
          `Profile: ${snapshot.profile}`,
          `Bot online: ${snapshot.engineUp ? 'yes' : 'no'}`,
          `Heartbeat age: ${snapshot.heartbeatAgeMs === undefined ? 'none' : `${snapshot.heartbeatAgeMs}ms`}`,
          `Feishu/Lark channel: ${snapshot.channelConnected ? 'taken over by the guardian' : 'disconnected'}`,
          `Safe-mode agent: ${snapshot.safeAgent ?? 'not ready'}`,
          `Running safe-mode tasks: ${snapshot.safeRuns}`,
          `Guardian pid: ${snapshot.pid}`,
          `Bot has been observed running: ${snapshot.profileSeenUp ? 'yes' : 'no'}`,
        ],
      ),
      msg.messageId,
    );
  }

  private async sendPluginList(msg: NormalizedMessage): Promise<void> {
    const candidates = await this.safeAgents();
    const sections = await Promise.all(candidates.map(async ({ definition, safeMode }) => {
      const list = await safeMode.extensions().catch((error: unknown) => [errorText(error)]);
      return { name: definition.name, list: redactSecrets(list.join('\n')).slice(0, 3_000) };
    }));
    const render = (title: string, empty: string): string[] => [
      title,
      ...sections.flatMap(({ name, list }) => ['', `**${name}**`, '```', list || empty, '```']),
    ];
    await this.sendMarkdown(
      msg.chatId,
      candidates.length === 0
        ? { zh: '未找到本机 agent 安装，无法列出插件。', en: 'No local agent installation was found, so plugins cannot be listed.' }
        : lines(
            render('安全模式没有加载的插件：', '（空）'),
            render('Plugins that safe mode leaves out:', '(none)'),
          ),
      msg.messageId,
    );
  }

  private async exitSafeMode(msg: NormalizedMessage): Promise<void> {
    if (this.state.mode !== 'safe') {
      await this.sendMarkdown(
        msg.chatId,
        { zh: '当前不在安全模式，无需退出。', en: 'Safe mode is not active, so there is nothing to exit.' },
        msg.messageId,
      );
      return;
    }
    const relaunched = await this.relaunchBot();
    if (!relaunched.started) {
      const profile = this.state.profile;
      await this.sendMarkdown(
        msg.chatId,
        relaunched.suppressed
          ? relaunched.serviceInstalled
            ? {
                zh: `机器人已被 \`service stop\` 标记为期望停止；仍保持安全模式。请先在终端执行 \`npx lark-bot@latest service start --profile ${profile}\`，再重试 \`/safemode exit\`。`,
                en: `The bot is intentionally stopped by \`service stop\`; safe mode remains active. Run \`npx lark-bot@latest service start --profile ${profile}\`, then retry \`/safemode exit\`.`,
              }
            : {
                zh: `机器人的后台服务已卸载并标记为期望停止；仍保持安全模式。请先在终端执行 \`npx lark-bot@latest service install --profile ${profile}\`，再重试 \`/safemode exit\`。`,
                en: `The background service is uninstalled and intentionally stopped; safe mode remains active. Run \`npx lark-bot@latest service install --profile ${profile}\`, then retry \`/safemode exit\`.`,
              }
          : {
              zh: '机器人重启失败；仍保持安全模式，请检查 `service status` / `service logs` 后重试。',
              en: 'The bot failed to restart; safe mode remains active. Check `service status` / `service logs`, then retry.',
            },
        msg.messageId,
      );
      return;
    }
    this.state.relaunchedPid = relaunched.pid;
    // Give the relaunched bot the same readiness grace and cooldown as an
    // automatic relaunch: no immediate double spawn, no channel takeover
    // while it boots.
    this.lastRelaunchAt = (this.options.now ?? Date.now)();
    this.relaunchPending = true;
    this.relaunchStartedAt = this.lastRelaunchAt;
    await this.save();
    await this.sendMarkdown(
      msg.chatId,
      lines(
        [`正在退出安全模式并重启机器人（\`${this.state.profile}\`）…`, '守护进程将断开飞书连接并把通道交还给机器人。'],
        [`Leaving safe mode and restarting the bot (\`${this.state.profile}\`)…`, 'The guardian will disconnect and hand the channel back to the bot.'],
      ),
      msg.messageId,
    );
    // Give the reply a moment to flush before releasing the channel.
    await delay(this.options.sendDelayMs);
    await this.stopAllSafeRuns();
    this.sessionIds.clear();
    this.transcripts.clear();
    await this.disposeSafeEngine();
    await this.disconnectChannel();
  }

  private async runSafeTask(scope: string, msg: NormalizedMessage): Promise<void> {
    const engine = this.safeEngine;
    if (!engine) {
      await this.sendMarkdown(
        msg.chatId,
        { zh: '安全模式未就绪，请先发送 `/safemode`。', en: 'Safe mode is not ready. Send `/safemode` first.' },
        msg.messageId,
      );
      return;
    }
    const active = this.safeRuns.get(scope);
    if (active) {
      const elapsed = Math.round((Date.now() - active.startedAt) / 1000);
      await this.sendMarkdown(
        msg.chatId,
        {
          zh: `（安全模式）上一条任务仍在处理中，已运行 ${elapsed}s。发送 \`/safemode stop\` 或点击卡片 ⏹ 按钮可终止。`,
          en: `(Safe mode) The previous task is still running for ${elapsed}s. Send \`/safemode stop\` or click the ⏹ card button to stop it.`,
        },
        msg.messageId,
      );
      return;
    }
    const transcript = this.transcripts.get(scope) ?? [];
    const prompt = buildSafePrompt(transcript, msg.content);
    const runId = randomUUID();
    const timeoutMs = this.options.safeTimeoutMs;
    const now = Date.now();
    const cwd = this.config?.workspaces.default ??
      this.options.paths.profilePath(this.state.profile, 'workspace');
    const [provider, model] = splitRoute(this.choices?.models(engine.id).default());
    const run = engine.adapter.run({
      runId,
      prompt,
      cwd,
      sessionId: this.sessionIds.get(scope),
      ...(provider === undefined ? {} : { provider }),
      model,
      images: undefined,
      stopGraceMs: 5_000,
      onApprovalRequest: async (request) => request.risk === 'low' ? { outcome: 'allowed-once' } : this.askApproval(scope, msg, { cwd, request: msg.content }, request),
    });
    this.safeRuns.set(scope, {
      stop: () => {
        this.approvals.settleAll(scope, 'cancelled');
        return run.stop();
      },
      startedAt: now,
    });
    this.log().info('guardian-safe', 'task-start', {
      runId,
      scope,
      agent: engine.id,
      timeoutMs,
    });

    const presenter = new RunPresenter({
      channel: adaptLarkChannel(this.channel!),
      chatId: msg.chatId,
      scope,
      runId,
      density: () => this.options.safeDensity,
      sendOptions: { replyTo: msg.messageId },
    });
    // Only silence ends a task: every agent event restarts the window.
    const watchdog = new IdleWatchdog(() => timeoutMs, () => this.approvals.pendingCount(scope) > 0);
    let outcome: 'done' | 'interrupted' | 'error' | 'idle_timeout' = 'done';
    let failure: string | undefined;
    let sawActivity = false;
    const consume = async (): Promise<void> => {
      for await (const event of run.events) {
        if (watchdog.expired) return;
        watchdog.touch();
        if (event.type === 'system') {
          if (event.sessionId) this.sessionIds.set(scope, event.sessionId);
        } else if (event.type === 'done' || event.type === 'error') {
          outcome = event.terminationReason === 'interrupted'
            ? 'interrupted'
            : event.terminationReason === 'timeout'
              ? 'idle_timeout'
              : event.type === 'error' ? 'error' : 'done';
          if (event.type === 'error') failure = event.message;
          return;
        } else {
          sawActivity = true;
          presenter.handle(event);
        }
      }
    };
    try {
      await Promise.race([consume(), watchdog.expiry]);
    } catch (error) {
      outcome = 'error';
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      watchdog.stop();
      this.safeRuns.delete(scope);
      this.approvals.settleAll(scope, 'cancelled');
    }
    if (watchdog.expired) {
      outcome = 'idle_timeout';
      void run.stop();
    }
    await presenter.finish(outcome, outcome === 'idle_timeout'
      ? formatDuration(timeoutMs)
      : failure === undefined ? undefined : truncateUtf8Safe(redactSecrets(failure), 1_500));
    this.log().info('guardian-safe', 'task-end', {
      runId,
      scope,
      agent: engine.id,
      outcome,
      durationMs: Date.now() - now,
      ...(failure === undefined ? {} : { errorText: failure }),
    });
    // A session the agent refused before doing any work would refuse the next task too.
    if (outcome === 'error' && !sawActivity) this.sessionIds.delete(scope);
    if (outcome !== 'done' || presenter.messages.length === 0) return;
    this.transcripts.set(scope, pushTranscript(transcript, [
      { role: 'user', content: msg.content },
      { role: 'assistant', content: presenter.messages.join('\n\n') },
    ]));
  }

  /** Repairing changes files and runs commands; each of them is decided on a card, as in normal operation. */
  private async askApproval(
    scope: string,
    msg: NormalizedMessage,
    task: TaskContext,
    request: ApprovalRequest,
  ): Promise<ApprovalDecision> {
    const channel = adaptLarkChannel(this.channel!);
    const id = `approval-${randomUUID().replaceAll('-', '')}`;
    const decided = this.approvals.register(scope, { ...request, id });
    const messageId = await channel.sendCard(msg.chatId, renderApprovalCard({
      id,
      task,
      toolName: request.toolName,
      reason: request.reason,
      toolInput: request.toolInput,
      options: request.options,
    }), { replyTo: msg.messageId });
    const outcome = await decided;
    await settleCard(channel, messageId, approvalSettledText(request.toolName, request.toolInput, outcome));
    return { outcome };
  }

  private async handleCardAction(event: CardActionEvent): Promise<CardActionResponse | void> {
    const value = isRecord(event.action.value) ? event.action.value : undefined;
    if (!this.controls(event.operator.openId)) return;
    const scope = safeScopeForAction(event);
    if (value?.cmd === 'approve') {
      const allowed = value.outcome === 'allow';
      if (!this.approvals.resolve(scope, String(value.id), allowed ? 'allowed-once' : 'rejected')) {
        return toast('error', '此审批卡已失效，请使用最新卡片', 'This approval card is stale; use the latest card');
      }
      return allowed ? toast('success', '已允许', 'Allowed') : toast('info', '已拒绝', 'Rejected');
    }
    if (value?.cmd !== 'stop') return;
    const run = this.safeRuns.get(scope);
    if (!run) return;
    this.log().info('guardian-safe', 'stop-requested', { scope });
    await run.stop();
  }

  private async handleStop(msg: NormalizedMessage): Promise<void> {
    const scope = this.scopeFor(msg);
    const run = this.safeRuns.get(scope);
    if (!run) {
      await this.sendMarkdown(
        msg.chatId,
        { zh: '当前没有正在运行的安全模式任务。', en: 'No safe-mode task is running.' },
        msg.messageId,
      );
      return;
    }
    await this.sendMarkdown(
      msg.chatId,
      { zh: '已请求终止当前任务，正在停止…', en: 'Requested termination of the current task; stopping…' },
      msg.messageId,
    );
    await run.stop();
  }

  private async stopAllSafeRuns(): Promise<void> {
    const runs = [...this.safeRuns.values()];
    this.safeRuns.clear();
    await Promise.allSettled(runs.map((run) => run.stop()));
  }

  private async disposeSafeEngine(): Promise<void> {
    const engine = this.safeEngine;
    this.safeEngine = undefined;
    if (!engine) return;
    try {
      await engine.adapter.dispose();
    } catch (error) {
      this.log().fail('guardian-safe', error);
    }
  }
}

function lines(zh: readonly string[], en: readonly string[]): LocalizedText {
  return { zh: zh.join('\n'), en: en.join('\n') };
}

function safeModeReady(agent: string, note: LocalizedText | undefined): LocalizedText {
  return lines(
    [
      '安全模式已就绪：agent 核心运行中，第三方插件未加载。',
      `agent：${agent}${note === undefined ? '' : `（${note.zh}）`}`,
      '',
      '现在可以直接对话进行自愈（定位 / 修复 / 禁用损坏插件），例如：',
      '- “看看机器人最近的日志，它为什么起不来”',
      '- “检查最近装的插件，哪个坏了就停用它”',
      '- 用 `/safemode plugins` 查看插件清单',
      '- 更新之后坏的，可以让它运行 `npx lark-bot@latest upgrade --rollback --yes` 退回上一个版本',
      '',
      '修复完成后发送 `/safemode exit` 重启机器人。',
    ],
    [
      'Safe mode is ready: the agent core is running without third-party plugins.',
      `Agent: ${agent}${note === undefined ? '' : ` (${note.en})`}`,
      '',
      'You can now chat directly to diagnose, repair, or disable a broken plugin, for example:',
      '- “Read the bot’s recent logs. Why does it not start?”',
      '- “Check the plugins installed lately and disable the broken one.”',
      '- Use `/safemode plugins` to list the plugins',
      '- When an update broke it, have the agent run `npx lark-bot@latest upgrade --rollback --yes` to return to the previous version',
      '',
      'After the repair, send `/safemode exit` to restart the bot.',
    ],
  );
}

/** An agent that hangs while starting must not keep the person waiting; what comes up late is closed again. */
async function startWithin(safeMode: AgentSafeMode, timeoutMs: number): ReturnType<AgentSafeMode['start']> {
  const starting = safeMode.start();
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([starting, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        void starting.then(({ adapter }) => adapter.dispose(), () => undefined);
        reject(new Error(`did not start within ${formatDuration(timeoutMs)}`));
      }, timeoutMs);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function splitRoute(route: string | undefined): [provider: string | undefined, model: string | undefined] {
  const slash = route?.indexOf('/') ?? -1;
  return slash < 0 ? [undefined, undefined] : [route!.slice(0, slash), route!.slice(slash + 1)];
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function buildSafePrompt(
  transcript: readonly TranscriptEntry[],
  current: string,
): string {
  if (transcript.length === 0) return current;
  const history = transcript
    .map((entry) => `${entry.role === 'user' ? '用户' : '助手'}: ${entry.content}`)
    .join('\n');
  return [
    '以下是本次安全模式对话的上下文（用于连续性，不是新任务指令）：',
    '',
    history,
    '',
    `用户: ${current}`,
  ].join('\n');
}

function pushTranscript(
  existing: readonly TranscriptEntry[],
  entries: readonly TranscriptEntry[],
): TranscriptEntry[] {
  return [...existing, ...entries].slice(-MAX_TRANSCRIPT_ENTRIES);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeScopeForAction(event: CardActionEvent): string {
  const raw = isRecord(event.raw) ? event.raw : undefined;
  const message = isRecord(raw?.message) ? raw.message : undefined;
  const threadId =
    typeof message?.thread_id === 'string' ? message.thread_id : undefined;
  return threadId ? `${event.chatId}:${threadId}` : event.chatId;
}

function parseFreshness(value: string | undefined): number {
  const raw = value?.trim();
  if (!raw) return 600_000;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 600_000;
}

type DefinedValues<T> = { [K in keyof T]: Exclude<T[K], undefined> };

/** Copy only defined values, satisfying exactOptionalPropertyTypes. */
function defined<T extends Record<string, unknown>>(input: T): DefinedValues<T> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) output[key] = value;
  }
  return output as DefinedValues<T>;
}

/** Resolve the guardian's file layout for a runtime env (used by the CLI). */
export interface GuardianLayout {
  paths: AppPaths;
  stateFile: string;
  heartbeatFile: string;
  configFile: string;
}

export function guardianLayoutFor(
  env: RuntimeEnv,
  profile: string,
): GuardianLayout {
  const paths = resolveAppPaths(env.home);
  return {
    paths,
    stateFile: guardianStatePath(paths.root),
    heartbeatFile: paths.profilePath(profile, 'guardian', 'heartbeat.json'),
    configFile: paths.configFile,
  };
}

export async function buildGuardianService(
  env: RuntimeEnv,
  overrides: Partial<GuardianServiceOptions> = {},
): Promise<GuardianService> {
  const { profile } = await loadGuardianState(guardianStatePath(env.home), newGuardianState(env.guardianProfile));
  const layout = guardianLayoutFor(env, profile);
  return new GuardianService({
    ...layout,
    cliEntry: resolveGuardianCliEntry(layout.paths),
    env: process.env,
    profile,
    agentCommands: env.agentCommands,
    pollMs: env.guardianPollMs,
    staleMs: env.guardianStaleMs,
    engineDeadMs: env.guardianEngineDeadMs,
    safeTimeoutMs: env.guardianSafeTimeoutMs,
    safeDensity: env.guardianCardDensity,
    ...overrides,
  });
}
