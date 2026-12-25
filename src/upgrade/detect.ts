/**
 * Read-only detection of the current installation state for `lark-bot
 * upgrade`: which package version is installed, which version the running CLI
 * is, whether the bots / guardian are currently up, and where the guardian service entry lives.
 *
 * Nothing here mutates anything — the command composes these facts to decide
 * what (if anything) needs upgrading and how to surface running-instance
 * guidance safely.
 */

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import type { AppPaths } from '../config/app-paths.js';
import {
  listProcesses,
  matchGuardianProcess,
  matchProfileProcess,
  type ProfileProcess,
} from '../guardian/process.js';
import { guardianServiceFilePath } from '../guardian/install.js';
import { ownPackageInfo, type OwnPackageInfo } from '../platform/own-package.js';
import { installedVersion } from './app-install.js';
import {
  isHeartbeatFresh,
  readHeartbeat,
} from '../guardian/heartbeat.js';

export interface GuardianStatus {
  /** Service entry (systemd unit / LaunchAgent / Windows startup .cmd) exists. */
  installed: boolean;
  /** A live `… guardian run` process was found. */
  running: boolean;
}

export interface UpgradeDetection {
  /** The CLI package currently executing this command. */
  own: OwnPackageInfo;
  /** The version background services run (if any). */
  installed: string | undefined;
  profile: string;
  /** A running `lark-bot start` process per bot, the upgraded profile last. */
  bots: Array<{ profile: string; process: ProfileProcess | undefined }>;
  guardian: GuardianStatus;
  /** Whether the engine heartbeat of the profile is fresh. */
  heartbeatFresh: boolean;
}

export interface DetectUpgradeStateOptions {
  paths: AppPaths;
  profile: string;
  /** Every other bot of this data directory: they all run the same installed copy. */
  otherProfiles?: readonly string[];
  /** Root for the guardian service entry (defaults to homedir; tests). */
  guardianRoot?: string;
  /** Injectable process lister (tests). */
  listProcessesFn?: typeof listProcesses;
  /** Heartbeat staleness threshold (default 15s, mirroring the guardian). */
  staleMs?: number;
}

export async function detectUpgradeState(options: DetectUpgradeStateOptions): Promise<UpgradeDetection> {
  const { paths, profile } = options;
  const processes = await (options.listProcessesFn ?? listProcesses)();
  const heartbeat = await readHeartbeat(paths.profilePath(profile, 'guardian', 'heartbeat.json'));
  return {
    own: ownPackageInfo(),
    installed: installedVersion(paths),
    profile,
    bots: [...(options.otherProfiles ?? []), profile].map((name) => ({
      profile: name,
      process: processes.find((entry) => matchProfileProcess(entry.cmdline, name)),
    })),
    guardian: {
      installed: existsSync(guardianServiceFilePath(process.platform, options.guardianRoot ?? homedir())),
      running: processes.some((entry) => matchGuardianProcess(entry.cmdline)),
    },
    heartbeatFresh: isHeartbeatFresh(heartbeat, options.staleMs ?? 15_000),
  };
}
