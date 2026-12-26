import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { log } from '../../core/logger.js';
import { writeFileAtomic } from '../../platform/atomic-write.js';
import type { AgentModelRoute } from '../types.js';

const fileIn = (stateDir: string): string => join(stateDir, 'last-default-model.json');

/**
 * Which model dsh uses when nobody chose one depends on how the user signed in, and only a running dsh can say it.
 * Safe mode has nobody to ask, so the last answer is kept for it. Work goes on when it cannot be written.
 */
export async function rememberDefault(stateDir: string, route: AgentModelRoute): Promise<void> {
  try {
    await writeFileAtomic(fileIn(stateDir), `${JSON.stringify(route)}\n`);
  } catch (error) {
    log.warn('dsh', 'default-model-not-kept', { error });
  }
}

/** Safe mode is there for a computer where something broke, so an unreadable answer is none. */
export async function lastDefault(stateDir: string): Promise<AgentModelRoute | undefined> {
  try {
    return JSON.parse(await readFile(fileIn(stateDir), 'utf8')) as AgentModelRoute;
  } catch {
    return undefined;
  }
}
