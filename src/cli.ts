import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Command, Option } from 'commander';
import { runExport, runImport } from './cli/commands/transfer.js';
import { runOpen } from './cli/commands/open.js';
import { runLeave } from './cli/commands/leave.js';
import { runDoctor } from './cli/commands/doctor.js';
import { runBot } from './cli/commands/run.js';
import { runSetup } from './cli/commands/setup.js';
import { runUpgrade } from './cli/commands/upgrade.js';
import { runServiceCommand } from './cli/commands/service.js';
import {
  installGuardianCommand,
  runGuardian,
  statusGuardianCommand,
  uninstallGuardianCommand,
} from './cli/commands/guardian.js';
import { runSupervise } from './cli/commands/supervise.js';
import { beforeLogin, holdUntilLogin } from './service/before-login.js';
import { runGuardianUpdateWorker } from './guardian/update-handoff.js';
import { ownPackageInfo } from './platform/own-package.js';
import { runBotCommand, type BotCommandOptions } from './cli/commands/bot.js';

export interface StartOptions {
  profile?: string;
  workspace?: string;
  appId?: string;
  appSecret?: string;
  tenant?: string;
}

function addBotOptions(command: Command): Command {
  return command
    .option('--profile <name>', 'bot profile (default: default)')
    .option('--workspace <path>', 'initial working directory')
    .option('--app-id <id>', 'existing Feishu/Lark app id')
    .option('--app-secret <secret>', 'existing Feishu/Lark app secret')
    .option('--tenant <tenant>', 'feishu or lark');
}

export function buildProgram(): Command {
  const program = new Command();
  const { version } = ownPackageInfo();

  program
    .name('hailit')
    .description('Turn Feishu / Lark into the interface of every agent')
    .version(version, '-v, --version');

  addBotOptions(
    program
      .command('setup')
      .description('Create the Feishu/Lark app by QR code (or use an existing one) and run the bot in the background')
      .option('--agent <id>', 'the agent that does the work (default: the first one installed)')
      .option('--no-guardian', 'do not install the safety-net guardian'),
  ).action(async (opts: StartOptions & { agent?: string; guardian?: boolean }) => {
    await runSetup(opts);
  });

  addBotOptions(
    program
      .command('start')
      .description('Run the bot in the foreground')
      .addOption(new Option('--env-file <path>', 'private environment snapshot of the background service').hideHelp()),
  ).action(async (opts: StartOptions & { envFile?: string }) => {
    await runBot(opts);
  });

  addBotOptions(
    program
      .command('doctor')
      .description('Run local diagnostics'),
  ).action(async (opts: StartOptions) => {
    await runDoctor({ ...opts, version });
  });

  program
    .command('upgrade')
    .description('One-command full upgrade: package + guardian, running-instance safe')
    .option('--profile <name>', 'bot to check afterwards (default: default)')
    .option('--check', 'report installed vs latest versions and running state without changing anything')
    .option('-y, --yes', 'skip the interactive confirmation')
    .option('--no-guardian', 'do not install / upgrade the safety-net guardian')
    .option('--restart', 'restart the guardian service and the bots after upgrading')
    .option('--rollback', 'reinstall the previously recorded version')
    .option('--force', 'proceed with the running package version when npm latest is unreachable')
    .option('--package <spec>', 'explicit name@version spec (advanced)')
    .action(async (opts: {
      profile?: string;
      check?: boolean;
      yes?: boolean;
      guardian?: boolean;
      restart?: boolean;
      rollback?: boolean;
      force?: boolean;
      package?: string;
    }) => {
      await runUpgrade({
        ...(opts.profile ? { profile: opts.profile } : {}),
        check: opts.check === true,
        yes: opts.yes === true,
        guardian: opts.guardian !== false,
        restart: opts.restart === true,
        rollback: opts.rollback === true,
        force: opts.force === true,
        ...(opts.package ? { packageSpec: opts.package } : {}),
      });
    });

  const guardian = program
    .command('guardian')
    .description(
      'Safety-net guardian: a minimal process independent of the bot that keeps the Feishu rescue entrance alive',
    );

  guardian
    .command('run')
    .description('Run the guardian in the foreground (system service entry point)')
    .option('--profile <name>', 'bot to watch / relaunch (default from state)')
    .action(async (opts: { profile?: string }) => {
      await runGuardian(opts);
    });

  guardian
    .command('install')
    .description('Install the guardian as a system-level resident service')
    .option('--profile <name>', 'bot to watch / relaunch (default: default)')
    .action(async (opts: { profile?: string }) => {
      await installGuardianCommand(opts);
    });

  guardian
    .command('uninstall')
    .description('Remove the system service entry (state file is kept)')
    .action(async () => {
      await uninstallGuardianCommand();
    });

  guardian
    .command('status')
    .description('Show guardian / bot / safe-mode state')
    .option('--profile <name>', 'bot to inspect')
    .action(async (opts: { profile?: string }) => {
      await statusGuardianCommand(opts);
    });

  const service = program
    .command('service')
    .description('Manage the background service of a bot');
  for (const action of ['install', 'start', 'status', 'restart', 'stop', 'uninstall'] as const) {
    service
      .command(action)
      .description(`${action} the background service`)
      .option('--profile <name>', 'bot profile (default: default)')
      .action(async (opts: { profile?: string }) => {
        await runServiceCommand(action, opts);
      });
  }
  service
    .command('logs')
    .description('Show the logs of the background service')
    .option('--profile <name>', 'bot profile (default: default)')
    .option('-n, --lines <count>', 'number of trailing lines', '100')
    .option('-f, --follow', 'follow new log output')
    .action(async (opts: { profile?: string; lines?: string; follow?: boolean }) => {
      const lines = Number.parseInt(opts.lines ?? '100', 10);
      await runServiceCommand('logs', {
        ...(opts.profile ? { profile: opts.profile } : {}),
        lines: Number.isFinite(lines) ? lines : 100,
        follow: opts.follow === true,
      });
    });

  const bots = program
    .command('bot')
    .description('Add, inspect and remove isolated Feishu/Lark bot instances');
  bots.command('add <name>')
    .description('Create and start an isolated bot instance')
    .option('--app-id <id>', 'existing Feishu/Lark app id (otherwise QR onboarding)')
    .option('--app-secret <secret>', 'existing Feishu/Lark app secret')
    .option('--tenant <tenant>', 'feishu or lark')
    .option('--workspace <path>', 'default workspace')
    .option('--agent <id>', 'the agent that does the work (default: the first one installed)')
    .option('--model <route>', 'default provider/model route')
    .action(async (name: string, opts: BotCommandOptions) => {
      await runBotCommand('add', { name, ...opts });
    });
  bots.command('list')
    .description('List bot instances and service state')
    .action(async () => runBotCommand('list', {}));
  bots.command('status <name>')
    .description('Show one bot instance')
    .action(async (name: string) => runBotCommand('status', { name }));
  bots.command('remove <name>')
    .description('Stop and remove one instance while preserving its session data')
    .action(async (name: string) => runBotCommand('remove', { name }));

  program
    .command('open')
    .description('Open the page where everything about this computer is set up')
    .option('--no-browser', 'print the address instead')
    .action(async (opts: { browser: boolean }) => {
      await runOpen(opts);
    });
  program
    .command('leave')
    .description('Stop and remove the background services from this computer; conversations and settings stay')
    .option('--packaged', 'only what the installer set up; used when it is removed')
    .action(async (opts: { packaged?: boolean }) => {
      await runLeave(opts);
    });
  program
    .command('export [file]')
    .description('Take everything along: all bots, sessions and settings in one file')
    .action(async (file?: string) => {
      await runExport(file);
    });
  program
    .command('import <file>')
    .description('Go on here with what was exported elsewhere')
    .option('--replace', 'replace the bots, sessions and settings of this computer')
    .action(async (file: string, opts: { replace?: boolean }) => {
      await runImport(file, opts);
    });

  const early = program
    .command('before-login')
    .description('Whether the bots come up with the computer, before anyone signs in');
  early.command('on').description('Come up with the computer').action(async () => {
    await beforeLogin().enable();
  });
  early.command('off').description('Come up when the user signs in').action(async () => {
    await beforeLogin().disable();
  });
  early.command('status').description('Show the current choice').action(async () => {
    process.stdout.write(await beforeLogin().enabled() ? '开机就运行，不用先登录\n' : '登录电脑后运行\n');
  });
  early.command('run', { hidden: true }).action(async () => {
    await holdUntilLogin();
  });

  program
    .command('guardian-update-worker', { hidden: true })
    .description('Complete an approved in-chat update outside the process of the bot')
    .requiredOption('--state-file <path>', 'durable guardian update state')
    .requiredOption('--request-id <id>', 'approved update request id')
    .action(async (opts: { stateFile: string; requestId: string }) => {
      await runGuardianUpdateWorker({ stateFile: opts.stateFile, id: opts.requestId });
    });

  program
    .command('service-supervise', { hidden: true })
    .description('Portable service supervisor')
    .option('--profile <name>', 'bot profile (default: default)')
    .requiredOption('--env-file <path>', 'private service environment snapshot')
    .action(async (opts: { profile?: string; envFile: string }) => {
      await runSupervise(opts);
    });

  return program;
}

export async function main(argv: readonly string[] = process.argv): Promise<void> {
  try {
    await buildProgram().parseAsync([...argv]);
  } catch (error) {
    process.stderr.write(`\n❌ ${error instanceof Error ? error.message : String(error)}\n`);
    // What had already started would keep the process alive.
    process.exit(1);
  }
}

/**
 * True when this module is being executed directly (e.g. `node dist/cli.js start`)
 * rather than imported by a bin wrapper. The background service runs
 * `node <package>/dist/cli.js start`, so the bundle must self-execute in that case.
 */
export function isDirectInvocation(
  entry: string | undefined = process.argv[1],
  metaUrl: string = import.meta.url,
): boolean {
  if (!entry || !existsSync(entry)) return false;
  const [started, own] = [entry, fileURLToPath(metaUrl)].map((path) => realpathSync(path));
  return started === own;
}

if (isDirectInvocation()) {
  await main();
}
