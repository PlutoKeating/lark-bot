import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Command, Option } from 'commander';
import { runDoctor } from './cli/commands/doctor.js';
import { runBot } from './cli/commands/run.js';
import { runSetup } from './cli/commands/setup.js';
import { runUpgrade } from './cli/commands/upgrade.js';
import { runServiceCommand } from './cli/commands/service.js';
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
    .name('lark-bot')
    .description('Turn Feishu / Lark into the interface of every coding agent')
    .version(version, '-v, --version');

  addBotOptions(
    program
      .command('setup')
      .description('Create the Feishu/Lark app by QR code (or use an existing one) and run the bot in the background'),
  ).action(async (opts: StartOptions) => {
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
    .description('Install the latest version and restart the bots that run in the background')
    .option('--check', 'only report whether a new version is available')
    .action(async (opts: { check?: boolean }) => {
      await runUpgrade(opts);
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
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

if (isDirectInvocation()) {
  await main();
}
