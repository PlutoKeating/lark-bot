import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'cross-spawn';
import { resolveDshHome } from './config/dsh-runtime.js';
import { modelRows, type RuntimeLaunchSpec } from './managed-profile.js';
import { writeFileAtomic } from '../../platform/atomic-write.js';

/**
 * Core-only "safe mode" dsh profile provisioning.
 *
 * Safe mode must mount the dsh main core and NO third-party plugins (this is
 * what makes it useful when a broken plugin kills the full profile boot).
 * The minimal composition is the official core bundle plus the official
 * one-shot headless app — exactly the shipped `headless` template, under a
 * dedicated profile name we own (`<dsh-profile>-safe`) so it can never be
 * polluted by plugins installed into other profiles.
 *
 * Both bundles resolve from the dsh installation's own dependency closure
 * (dsh heals `$DSH_HOME/profiles/node_modules` on boot), so no pnpm install
 * is needed and the safe profile boots even when the normal profile's
 * node_modules / third-party plugins are broken.
 */

export const SAFE_CORE_BUNDLES = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-headless',
] as const;

export interface SafeProfileEnsureOptions {
  /** OS home used to resolve `~/.dsh` (same as the bridge runtime). */
  home: string;
  /** dsh profile name whose safe variant we manage (`lark-bot` → `lark-bot-safe`). */
  dshProfile: string;
  env?: NodeJS.ProcessEnv;
}

export interface SafeProfileEnsureResult {
  root: string;
  created: boolean;
}

export function safeProfileName(dshProfile: string): string {
  return `${dshProfile}-safe`;
}

export function safeProfileRoot(
  home: string,
  dshProfile: string,
  env?: NodeJS.ProcessEnv,
): string {
  return join(resolveDshHome(home, env), 'profiles', safeProfileName(dshProfile));
}

function safeRows(dshHome: string): string {
  try {
    return modelRows(dshHome);
  } catch {
    // A configuration that cannot be read is what safe mode may have to repair.
    return '[]\n';
  }
}

/**
 * Create the safe profile files when missing (only the models are
 * written every time, so a manually adjusted safe profile keeps working). Returns
 * the profile root and whether anything was created.
 */
export async function ensureSafeProfile(
  options: SafeProfileEnsureOptions,
): Promise<SafeProfileEnsureResult> {
  const root = safeProfileRoot(options.home, options.dshProfile, options.env);
  const name = safeProfileName(options.dshProfile);
  await mkdir(root, { recursive: true });
  let created = false;

  const manifest = join(root, 'package.json');
  if (!existsSync(manifest)) {
    await writeFile(
      manifest,
      `${JSON.stringify(
        {
          name: `dsh-profile-${name}`,
          private: true,
          dependencies: {},
          dsh: {
            profile: {
              bundles: [...SAFE_CORE_BUNDLES],
            },
          },
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    created = true;
  }

  const rootConfig = join(root, 'cordis.yml');
  if (!existsSync(rootConfig)) {
    await writeFile(
      rootConfig,
      '# dsh profile root - an empty entry list; the tree is composed as patches.\n[]\n',
      'utf8',
    );
    created = true;
  }

  // The models people set up in dsh, and nothing else of their profiles. Private endpoints may be among them.
  await writeFileAtomic(join(root, 'cordis.patch.yml'), safeRows(resolveDshHome(options.home, options.env)), { mode: 0o600 });

  const workspace = join(root, 'pnpm-workspace.yaml');
  if (!existsSync(workspace)) {
    await writeFile(
      workspace,
      [
        'packages:',
        '  - .',
        '',
        '',
        'nodeLinker: hoisted',
        'autoInstallPeers: false',
        '',
      ].join('\n'),
      'utf8',
    );
    created = true;
  }

  return { root, created };
}

export interface SafeProfileProbeOptions {
  /** How dsh starts with the safe profile. */
  launch: RuntimeLaunchSpec;
  /** Injectable runner for tests. */
  run?: (
    command: string,
    args: readonly string[],
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
}

export interface SafeProfileProbeResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  error?: string;
}

async function defaultRun(
  command: string,
  args: readonly string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error: Error) => {
      resolve({ code: 1, stdout, stderr: `${error.message}\n` });
    });
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

/**
 * Probe the safe profile with the boot-free `dsh --dump-config` invocation:
 * it composes the bundle layers and the user patch without mounting any
 * plugin, which is exactly the "can the core still resolve" check. Failures
 * (unresolvable bundles / broken patch) are surfaced to the user in Feishu.
 */
export async function probeSafeProfile(
  options: SafeProfileProbeOptions,
): Promise<SafeProfileProbeResult> {
  const run = options.run ?? defaultRun;
  const { command, args, profile } = options.launch;
  const result = await run(command, [...args, '--dump-config']);
  if (result.code === 0) {
    return { ok: true, stdout: result.stdout, stderr: result.stderr };
  }
  const tail = result.stderr.trim().split('\n').slice(-5).join('\n');
  return {
    ok: false,
    stdout: result.stdout,
    stderr: result.stderr,
    error: tail || `dsh --profile ${profile} --dump-config exited with code ${result.code}`,
  };
}
