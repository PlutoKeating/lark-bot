import { spawn } from 'node:child_process';

/** Runs a command to its end; a command that cannot start or takes too long fails like any other. */
export async function captureOutput(
  command: string,
  args: readonly string[],
  timeoutMs: number = 30_000,
  options: { cwd?: string; env?: NodeJS.ProcessEnv; umask?: number } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const previousUmask = options.umask !== undefined && process.platform !== 'win32'
      ? process.umask(options.umask)
      : undefined;
    const child = (() => {
      try {
        return spawn(command, [...args], {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          ...(options.cwd ? { cwd: options.cwd } : {}),
          ...(options.env ? { env: options.env } : {}),
        });
      } finally {
        if (previousUmask !== undefined) process.umask(previousUmask);
      }
    })();
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      resolve({ code: 1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ code: 1, stdout, stderr: `${stderr}\nETIMEDOUT` });
    }, timeoutMs);
    child.once('close', () => clearTimeout(timer));
  });
}
