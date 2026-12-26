import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { resolveAppPaths, type AppPaths } from '../config/app-paths.js';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { nodeLaunchCommand } from '../platform/path.js';
import { appCli } from '../upgrade/app-install.js';
import { runCommand, serviceCliArgs, serviceNameFor } from './command.js';
import { xmlEscape } from './macos-launchd.js';
import { ServiceManager } from './manager.js';
import type { CommandRunner } from './types.js';
import { beforeLoginScript, psQuote } from './windows-task.js';

/**
 * Whether the bots come up when the computer starts, before anyone signs in. Linux needs nothing but the user's own
 * consent; macOS and Windows want an administrator, whom they ask with a window of their own.
 */
export interface BeforeLogin {
  enabled(): Promise<boolean>;
  enable(): Promise<void>;
  disable(): Promise<void>;
}

export const LAUNCH_DAEMON_LABEL = 'io.lark-bot.before-login';
const LAUNCH_DAEMON = `/Library/LaunchDaemons/${LAUNCH_DAEMON_LABEL}.plist`;
/** The person may have to look for the password. */
const CONSENT_TIMEOUT_MS = 5 * 60_000;

export function beforeLogin(
  paths: AppPaths = resolveAppPaths(), platform: NodeJS.Platform = process.platform, run: CommandRunner = runCommand,
): BeforeLogin {
  if (platform === 'darwin') return new LaunchDaemon(paths, run);
  if (platform === 'win32') return new StartupTasks(paths, run);
  return new Linger(run);
}

async function must(run: ReturnType<CommandRunner>): Promise<void> {
  const { code, stderr, stdout } = await run;
  if (code !== 0) throw new Error(stderr.trim() || stdout.trim() || `exit ${code}`);
}

class Linger implements BeforeLogin {
  constructor(private readonly run: CommandRunner) {}

  async enabled(): Promise<boolean> {
    const { code, stdout } = await this.run('loginctl', ['show-user', userInfo().username, '--property=Linger', '--value']);
    return code === 0 && stdout.trim() === 'yes';
  }

  enable(): Promise<void> {
    return must(this.run('loginctl', ['enable-linger']));
  }

  disable(): Promise<void> {
    return must(this.run('loginctl', ['disable-linger']));
  }
}

/** Runs the bots from the start of the Mac until the user signs in; from then on their own agents do. */
export function buildLaunchDaemon(paths: AppPaths, user: string, home: string, nodePath: string): string {
  const argument = [...nodeLaunchCommand(nodePath), appCli(paths), 'before-login', 'run'];
  const log = join(paths.serviceDir, 'before-login.log');
  const text = (value: string): string => `<string>${xmlEscape(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${text(LAUNCH_DAEMON_LABEL)}
  <key>UserName</key>
  ${text(user)}
  <key>ProgramArguments</key>
  <array>
${argument.map((value) => `    ${text(value)}`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    ${text(home)}
    <key>LARK_BOT_HOME</key>
    ${text(paths.root)}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  ${text(log)}
  <key>StandardErrorPath</key>
  ${text(log)}
</dict>
</plist>
`;
}

class LaunchDaemon implements BeforeLogin {
  constructor(private readonly paths: AppPaths, private readonly run: CommandRunner) {}

  async enabled(): Promise<boolean> {
    return existsSync(LAUNCH_DAEMON);
  }

  async enable(): Promise<void> {
    const { username, homedir } = userInfo();
    const draft = join(tmpdir(), `${LAUNCH_DAEMON_LABEL}.${process.pid}.plist`);
    await writeFileAtomic(draft, buildLaunchDaemon(this.paths, username, homedir, process.execPath));
    try {
      // Not loaded now: the user is signed in, so it has nothing to do until the next start.
      await this.asAdministrator(`/usr/bin/install -o root -g wheel -m 644 '${draft}' '${LAUNCH_DAEMON}'`);
    } finally {
      await rm(draft, { force: true });
    }
  }

  disable(): Promise<void> {
    return this.asAdministrator(`/bin/rm -f '${LAUNCH_DAEMON}'`);
  }

  private asAdministrator(command: string): Promise<void> {
    const script = `do shell script ${JSON.stringify(command)} with administrator privileges`;
    return must(this.run('osascript', ['-e', script], { timeoutMs: CONSENT_TIMEOUT_MS }));
  }
}

class StartupTasks implements BeforeLogin {
  constructor(private readonly paths: AppPaths, private readonly run: CommandRunner) {}

  async enabled(): Promise<boolean> {
    const names = await this.tasks();
    if (names.length === 0) return false;
    const { code } = await this.powershell(beforeLoginScript('check', names));
    return code === 0;
  }

  enable(): Promise<void> {
    return this.elevated('on');
  }

  disable(): Promise<void> {
    return this.elevated('off');
  }

  private async tasks(): Promise<string[]> {
    return (await installedProfiles(this.paths)).map(serviceNameFor);
  }

  private powershell(script: string): ReturnType<CommandRunner> {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    return this.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { timeoutMs: CONSENT_TIMEOUT_MS });
  }

  private async elevated(state: 'on' | 'off'): Promise<void> {
    const encoded = Buffer.from(beforeLoginScript(state, await this.tasks()), 'utf16le').toString('base64');
    await must(this.powershell([
      `$ErrorActionPreference = 'Stop'`,
      `$done = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand',${psQuote(encoded)}`,
      `exit $done.ExitCode`,
    ].join('\n')));
  }
}

/** Bots that run as a service on this computer. */
export async function installedProfiles(paths: AppPaths): Promise<string[]> {
  const files = await readdir(paths.serviceDir).catch(() => [] as string[]);
  return files.flatMap((file) => /^(.+?)(?<!\.intent)\.json$/u.exec(file)?.[1] ?? []);
}

const consoleOwner = (): number => statSync('/dev/console').uid;

export interface HoldDeps {
  signedIn?: () => boolean;
  start?: (profile: string) => ChildProcess;
  pollMs?: number;
}

/** What the daemon of macOS runs: every bot that should be up, until its user signs in. */
export async function holdUntilLogin(paths: AppPaths = resolveAppPaths(), deps: HoldDeps = {}): Promise<void> {
  const signedIn = deps.signedIn ?? (() => consoleOwner() === process.getuid!());
  const start = deps.start ?? ((profile) => spawn(process.execPath, serviceCliArgs({
    cliJsPath: appCli(paths), profile, envFile: paths.serviceEnvFile(profile),
  }), { stdio: 'inherit' }));
  const wanted: string[] = [];
  for (const profile of await installedProfiles(paths)) {
    if ((await new ServiceManager({ profile, paths }).readIntent())?.desiredState !== 'stopped') wanted.push(profile);
  }
  const running = new Map<string, ChildProcess>();
  let over = false;
  const keep = (profile: string): void => {
    const child = start(profile);
    running.set(profile, child);
    child.once('exit', () => {
      running.delete(profile);
      if (!over) setTimeout(() => { if (!over) keep(profile); }, deps.pollMs ?? 5_000);
    });
  };
  if (!signedIn()) wanted.forEach(keep);
  while (!signedIn()) await new Promise((resolve) => { setTimeout(resolve, deps.pollMs ?? 1_000); });
  over = true;
  await Promise.all([...running.values()].map((child) => new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
  })));
}
