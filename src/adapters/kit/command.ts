import spawn from 'cross-spawn';
import type { AgentAvailability } from '../types.js';
import { errorMessage } from './errors.js';

const VERSION_TIMEOUT_MS = 15_000;

/** The agent has no use for the settings of the bot, and its commands could print them. */
export function agentEnvironment(): Record<string, string> {
  return Object.fromEntries(Object.entries(process.env)
    .filter((entry): entry is [string, string] => entry[1] !== undefined && !entry[0].startsWith('LARK_BOT_')));
}

/** Whether a command line agent is installed, from its `--version`. */
export function commandAvailability(command: string, args: readonly string[] = ['--version']): Promise<AgentAvailability> {
  return new Promise((resolve) => {
    const fail = (error: string): void => resolve({ ok: false, error, version: undefined });
    const child = spawn(command, [...args], {
      stdio: ['ignore', 'pipe', 'pipe'], env: agentEnvironment(), timeout: VERSION_TIMEOUT_MS, windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.once('error', (error) => fail(errorMessage(error)));
    child.once('close', (code) => {
      if (code === 0) resolve({ ok: true, error: undefined, version: stdout.trim() });
      else fail(stderr.trim() || `${command} ${args.join(' ')} exited with code ${code ?? 'unknown'}`);
    });
  });
}
