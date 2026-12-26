import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { delimiter } from 'node:path';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { sanitizeServicePath } from '../platform/path.js';
import { runCommand } from './command.js';
import type { CommandRunner } from './types.js';

const EXTRA_KEYS: readonly string[] = ['PATH', 'HOME'];
/** Belongs to one command, not to the service. */
const TRANSIENT_KEYS: readonly string[] = ['LARK_BOT_SETUP_PACKAGE', 'LARK_BOT_E2E'];

/** The bot keeps these in its own configuration; a copy here would undo every later change at the next start. */
const PROFILE_KEYS: readonly string[] = ['LARK_BOT_APP_ID', 'LARK_BOT_APP_SECRET'];

/** What the service needs from the shell that installs it, on top of what it already had. */
export function snapshotServiceEnv(
  source: NodeJS.ProcessEnv = process.env,
  extraKeys: readonly string[] = [],
  inherited: NodeJS.ProcessEnv = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of [...Object.entries(inherited), ...Object.entries(source)]) {
    if (value === undefined || TRANSIENT_KEYS.includes(key) || PROFILE_KEYS.includes(key)) continue;
    if (key.startsWith('LARK_BOT_') || EXTRA_KEYS.includes(key) || extraKeys.includes(key)) env[key] = value;
  }
  // `/upgrade` downloads the way the installation did. Only npm gets the proxy:
  // the Feishu connection must not depend on it.
  const proxy = source.HTTPS_PROXY || source.https_proxy || source.HTTP_PROXY || source.http_proxy;
  if (proxy && !source.LARK_BOT_UPGRADE_PROXY) env.LARK_BOT_UPGRADE_PROXY = proxy;
  if (env.PATH) {
    // An update may start from a place with a short PATH; what the service could find before must stay findable.
    const before = (inherited.PATH ?? '').split(delimiter).filter((entry) => existsSync(entry));
    env.PATH = sanitizeServicePath(process.execPath, [env.PATH, ...before].join(delimiter));
  }
  return env;
}

/** What a bot may take over from the process that starts it: the settings of that one belong to another bot. */
export function withoutBotSettings(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !key.startsWith('LARK_BOT_') || key === 'LARK_BOT_HOME'));
}

export function formatEnvFile(env: Record<string, string>): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`invalid service env key: ${key}`);
    }
    if (/[\r\n]/.test(value)) {
      throw new Error(`service env value for ${key} contains a newline`);
    }
    const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    lines.push(`${key}="${escaped}"`);
  }
  return `${lines.join('\n')}\n`;
}

export function parseEnvFile(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\(.)/g, '$1');
    } else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

export async function writeServiceEnv(
  file: string,
  env: Record<string, string>,
): Promise<void> {
  await writeFileAtomic(file, formatEnvFile(env), { mode: 0o600 });
}

export async function readServiceEnv(file: string): Promise<Record<string, string>> {
  try {
    const env = parseEnvFile(await readFile(file, 'utf8'));
    // Files of 0.1.0 still have them.
    for (const key of PROFILE_KEYS) delete env[key];
    return env;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

/** Windows has no POSIX mode bits; replace inherited ACLs with current-user full control. */
export async function secureWindowsServiceEnv(
  file: string,
  runner: CommandRunner = runCommand,
): Promise<void> {
  const identity = await runner('whoami.exe', ['/user', '/fo', 'csv', '/nh']);
  const sid = identity.code === 0
    ? identity.stdout.match(/S-\d+(?:-\d+)+/i)?.[0]
    : undefined;
  if (!sid) {
    throw new Error('无法解析当前 Windows access token SID；拒绝保存后台服务凭据快照。');
  }
  const result = await runner('icacls.exe', [
    file,
    '/inheritance:r',
    '/grant:r',
    `*${sid}:(F)`,
  ]);
  if (result.code !== 0) {
    throw new Error(
      `无法收紧后台服务凭据文件 ACL（exit ${result.code}）：${result.stderr.trim() || result.stdout.trim() || '未知错误'}`,
    );
  }
}
