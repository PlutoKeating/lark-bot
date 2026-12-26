import { execFile } from 'node:child_process';
import { nodeLaunchCommand } from '../platform/path.js';
import type { CommandRunner, ServiceSpec } from './types.js';

export const runCommand: CommandRunner = (command, args, options) =>
  new Promise((resolve) => {
    execFile(
      command,
      [...args],
      {
        cwd: options?.cwd,
        env: options?.env,
        maxBuffer: 16 * 1024 * 1024,
        timeout: options?.timeoutMs ?? 30_000,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        let code = 0;
        if (error) {
          const errorCode = (error as NodeJS.ErrnoException & { code?: unknown }).code;
          code = typeof errorCode === 'number' ? errorCode : 1;
        }
        resolve({ code, stdout: stdout ?? '', stderr: stderr ?? '' });
      },
    );
  });

export function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'default';
}

export function serviceNameFor(profile: string): string {
  return `lark-bot-${slugify(profile)}`;
}

export function launchdLabelFor(profile: string): string {
  return `io.lark-bot.${slugify(profile)}`;
}

/** CLI entry and arguments the OS runs for a background service. */
export function serviceCliArgs(
  spec: Pick<ServiceSpec, 'cliJsPath' | 'profile' | 'envFile'>,
  entry: 'start' | 'service-supervise' = 'start',
): string[] {
  return [spec.cliJsPath, entry, '--profile', spec.profile, '--env-file', spec.envFile];
}

export function posixServiceCommand(
  spec: ServiceSpec,
  entry?: 'start' | 'service-supervise',
): string[] {
  return [...nodeLaunchCommand(spec.nodePath, spec.env.PATH), ...serviceCliArgs(spec, entry)];
}
