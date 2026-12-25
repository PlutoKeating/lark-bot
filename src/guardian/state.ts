import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { writeFileAtomic } from '../platform/atomic-write.js';

/**
 * Persistent guardian state (`~/.lark-bot/guardian.json`).
 *
 * The guardian is a separate minimal process, so everything it needs to
 * resume after a restart lives here:
 *  - which profile to watch / relaunch; it also provides the Feishu
 *    credentials and access lists;
 *  - whether the profile was ever observed up (the takeover gate: we only
 *    occupy the Feishu channel after the profile has actually run);
 *  - the current mode (`standby` / `takeover` / `safe`).
 */

export function guardianStatePath(root: string): string {
  return join(root, 'guardian.json');
}

export type GuardianMode = 'standby' | 'takeover' | 'safe';

export interface GuardianState {
  schemaVersion: 1;
  profile: string;
  /** True once the profile was observed running (heartbeat or process). */
  profileSeenUp: boolean;
  mode: GuardianMode;
  /** PID of the full-profile relaunch spawned when exiting safe mode. */
  relaunchedPid?: number | undefined;
  updatedAt: string;
}

export function newGuardianState(profile: string = 'default'): GuardianState {
  return {
    schemaVersion: 1,
    profile,
    profileSeenUp: false,
    mode: 'standby',
    updatedAt: new Date().toISOString(),
  };
}

export async function loadGuardianState(
  file: string,
  fallback: GuardianState,
): Promise<GuardianState> {
  try {
    const raw = await readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as Partial<GuardianState>;
    if (parsed.schemaVersion !== 1) return fallback;
    return {
      schemaVersion: 1,
      profile: typeof parsed.profile === 'string' ? parsed.profile : fallback.profile,
      profileSeenUp: parsed.profileSeenUp === true || fallback.profileSeenUp === true,
      mode: parsed.mode === 'takeover' || parsed.mode === 'safe' ? parsed.mode : 'standby',
      relaunchedPid:
        typeof parsed.relaunchedPid === 'number' ? parsed.relaunchedPid : undefined,
      updatedAt: parsed.updatedAt ?? new Date().toISOString(),
    };
  } catch {
    return fallback;
  }
}

export async function saveGuardianState(
  file: string,
  state: GuardianState,
): Promise<void> {
  const next: GuardianState = { ...state, updatedAt: new Date().toISOString() };
  await mkdir(dirname(file), { recursive: true });
  await writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
}
