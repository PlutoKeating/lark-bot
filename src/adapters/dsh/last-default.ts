import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomic } from '../../platform/atomic-write.js';
import type { AgentModelRoute } from '../types.js';

const fileIn = (stateDir: string): string => join(stateDir, 'last-default-model.json');

/**
 * Which model dsh uses when nobody chose one depends on how the user signed in, and only a running dsh can say it.
 * Safe mode has nobody to ask, so the last answer is kept for it.
 */
export function rememberDefault(stateDir: string, route: AgentModelRoute): Promise<void> {
  return writeFileAtomic(fileIn(stateDir), `${JSON.stringify(route)}\n`);
}

export async function lastDefault(stateDir: string): Promise<AgentModelRoute | undefined> {
  try {
    return JSON.parse(await readFile(fileIn(stateDir), 'utf8')) as AgentModelRoute;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
