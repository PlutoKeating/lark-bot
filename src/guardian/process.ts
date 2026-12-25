import { spawn } from 'node:child_process';
import { captureOutput } from '../platform/capture-output.js';

/** The dot keeps it apart from the service of a bot whose profile is called `guardian`. */
export const GUARDIAN_LABEL = 'lark-bot.guardian';
export const GUARDIAN_LAUNCHD_LABEL = 'io.lark-bot-guardian';

/**
 * Minimal process observation used by the safety-net guardian.
 *
 * The guardian must decide whether "the bot is up" without importing any of
 * its code: a fresh heartbeat is authoritative, and a live `lark-bot start
 * --profile <name>` process is the fallback (it also catches the case where the bridge
 * never got to write a heartbeat because the start failed).
 */

export interface ProfileProcess {
  pid: number;
  /** Parent process id, when the platform exposes it (used to detect what the guardian started). */
  ppid?: number;
  cmdline: string;
}

function commandTokens(cmdline: string): string[] {
  const tokens: string[] = [];
  let token = '';
  let quote: '"' | "'" | undefined;
  const input = cmdline.trim();
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index] ?? '';
    const next = input[index + 1];
    if (character === '\\' && quote === undefined && next !== undefined && /[\s\\"']/u.test(next)) {
      token += next;
      index += 1;
    } else if (character === '\\' && quote === '"' && next === '"') {
      token += next;
      index += 1;
    } else if (quote !== undefined) {
      if (character === quote) quote = undefined;
      else token += character;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (/\s/u.test(character)) {
      if (token !== '') {
        tokens.push(token);
        token = '';
      }
    } else {
      token += character;
    }
  }
  if (token !== '') tokens.push(token);
  return tokens;
}

/** The CLI of this package: the bundle a service runs, or the command that npm links to. */
function isCliEntry(token: string): boolean {
  const normalized = token.replace(/\\/gu, '/').toLowerCase();
  return (
    (normalized.includes('/lark-bot/') && /\/(?:dist\/cli\.js|bin\/lark-bot\.mjs)$/u.test(normalized)) ||
    normalized.endsWith('/.bin/lark-bot') || normalized.endsWith('/bin/lark-bot')
  );
}

/** What follows `node <this package's CLI>`; undefined for every other process. */
function cliArguments(cmdline: string): string[] | undefined {
  const tokens = commandTokens(cmdline);
  const cliIndex = tokens.findIndex(isCliEntry);
  if (cliIndex < 1) return undefined;
  const executable = tokens[cliIndex - 1]?.replace(/\\/gu, '/').split('/').pop()?.toLowerCase();
  return executable === 'node' || executable === 'node.exe' ? tokens.slice(cliIndex + 1) : undefined;
}

function hasOnlyGuardianRunOptions(tokens: readonly string[]): boolean {
  for (let index = 0; index < tokens.length; index += 2) {
    if (tokens[index] !== '--profile') return false;
    if (tokens[index + 1] === undefined || tokens[index + 1]?.startsWith('--')) return false;
  }
  return true;
}

/** Match only this package's resident `guardian run` CLI shape. */
export function matchGuardianProcess(cmdline: string): boolean {
  const args = cliArguments(cmdline);
  if (args?.[0] !== 'guardian' || args[1] !== 'run') return false;
  return hasOnlyGuardianRunOptions(args.slice(2));
}

/** Match the engine itself, `lark-bot start`, for one profile; `service start` and the like only manage it. */
export function matchProfileProcess(cmdline: string, profile: string): boolean {
  const args = cliArguments(cmdline);
  if (args?.[0] !== 'start') return false;
  const index = args.findIndex((arg) => arg === '--profile' || arg.startsWith('--profile='));
  if (index < 0) return profile === 'default';
  const flag = args[index]!;
  return (flag === '--profile' ? args[index + 1] : flag.slice('--profile='.length)) === profile;
}

/**
 * List `{ pid, cmdline }` for every process on the machine. Uses `ps` on
 * POSIX and PowerShell's CIM query on Windows; both are available on the
 * supported platforms.
 */
export async function listProcesses(
  platform: NodeJS.Platform = process.platform,
  run: typeof captureOutput = captureOutput,
): Promise<ProfileProcess[]> {
  if (platform === 'win32') {
    return listProcessesWindows(run);
  }
  return listProcessesPosix(run);
}

async function listProcessesPosix(run: typeof captureOutput): Promise<ProfileProcess[]> {
  const { stdout } = await run('ps', ['-axo', 'pid=,ppid=,args='], 10_000);
  const result: ProfileProcess[] = [];
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (Number.isInteger(ppid) && ppid > 0) {
      result.push({ pid, ppid, cmdline: match[3] ?? '' });
    } else {
      result.push({ pid, cmdline: match[3] ?? '' });
    }
  }
  return result;
}

async function listProcessesWindows(run: typeof captureOutput): Promise<ProfileProcess[]> {
  const { stdout } = await run(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine | ConvertTo-Json -Compress',
    ],
    10_000,
  );
  try {
    const parsed: unknown = JSON.parse(stdout);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows.flatMap((row): ProfileProcess[] => {
      if (typeof row !== 'object' || row === null) return [];
      const record = row as Record<string, unknown>;
      const pid = Number(record.ProcessId);
      const ppid = Number(record.ParentProcessId);
      const cmdline = record.CommandLine;
      if (!Number.isInteger(pid) || pid <= 0 || typeof cmdline !== 'string') return [];
      if (Number.isInteger(ppid) && ppid > 0) return [{ pid, ppid, cmdline }];
      return [{ pid, cmdline }];
    });
  } catch {
    return [];
  }
}

export async function findProfileProcess(
  profile: string,
): Promise<ProfileProcess | undefined> {
  const processes = await listProcesses();
  return processes.find((entry) => matchProfileProcess(entry.cmdline, profile));
}

/** Return a resident guardian only when exactly one live identity is provable. */
export interface GuardianProcessDiscoveryOptions {
  platform?: NodeJS.Platform;
  currentPid?: number;
  uid?: number;
  run?: typeof captureOutput;
  isAlive?: (pid: number) => boolean;
}

async function managedGuardianPid(
  platform: NodeJS.Platform,
  run: typeof captureOutput,
  uid: number,
): Promise<number | undefined> {
  let result: { code: number; stdout: string };
  if (platform === 'linux') {
    result = await run(
      'systemctl',
      ['--user', 'show', `${GUARDIAN_LABEL}.service`, '--property=MainPID', '--value'],
      10_000,
    );
  } else if (platform === 'darwin') {
    result = await run(
      'launchctl',
      ['print', `gui/${uid}/${GUARDIAN_LAUNCHD_LABEL}`],
      10_000,
    );
  } else {
    return undefined;
  }
  if (result.code !== 0) return undefined;
  const raw = platform === 'darwin'
    ? /(?:^|\n)\s*pid\s*=\s*(\d+)\s*(?:\n|$)/u.exec(result.stdout)?.[1]
    : /^(\d+)\s*$/u.exec(result.stdout.trim())?.[1];
  const pid = Number(raw);
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

export async function findGuardianProcess(
  options: GuardianProcessDiscoveryOptions = {},
): Promise<ProfileProcess | undefined> {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? captureOutput;
  const isAlive = options.isAlive ?? isProcessAlive;
  const currentPid = options.currentPid ?? process.pid;
  const matches = (await listProcesses(platform, run)).filter(
    (entry) =>
      entry.pid !== currentPid &&
      matchGuardianProcess(entry.cmdline) &&
      isAlive(entry.pid),
  );
  // A version manager's node shim stays alive as the parent of the real node.
  const candidates = matches.filter((entry) => !matches.some((other) => other.ppid === entry.pid));
  if (candidates.length !== 1) return undefined;
  const candidate = candidates[0];
  if (candidate === undefined) return undefined;
  const servicePid = await managedGuardianPid(
    platform,
    run,
    options.uid ?? process.getuid?.() ?? 0,
  );
  if (servicePid !== undefined && servicePid !== candidate.pid && servicePid !== candidate.ppid) return undefined;
  return isAlive(candidate.pid) ? candidate : undefined;
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface DetachedSpawn {
  pid?: number | undefined;
}

/**
 * Spawn a detached process that keeps running after the guardian exits
 * (used to relaunch the bot when leaving safe mode). stdio is ignored so the
 * relaunched process never shares the guardian's console.
 */
export function spawnDetached(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): DetachedSpawn {
  const child = spawn(command, [...args], {
    detached: process.platform !== 'win32',
    stdio: 'ignore',
    windowsHide: true,
    env: { ...env },
  });
  if (child.pid !== undefined && process.platform !== 'win32') {
    child.unref();
  }
  return { pid: child.pid };
}
