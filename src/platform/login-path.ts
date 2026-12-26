import { delimiter } from 'node:path';
import { captureOutput } from './capture-output.js';

/** A program opened from the desktop does not get the PATH a terminal has, and agents are often found only there. */
export async function withLoginPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  run: typeof captureOutput = captureOutput,
): Promise<NodeJS.ProcessEnv> {
  if (platform === 'win32' || !env.SHELL) return env;
  const mark = '__HAILIT_PATH__';
  // `env` prints it the same way in every shell; in fish `$PATH` is a list.
  const { stdout } = await run(env.SHELL, ['-ilc', `echo ${mark}; env; echo ${mark}`], 10_000, { env });
  const path = /^PATH=(.*)$/mu.exec(stdout.split(mark)[1] ?? '')?.[1];
  if (!path) return env;
  return { ...env, PATH: [...new Set([...path.split(delimiter), ...(env.PATH ?? '').split(delimiter)])].filter(Boolean).join(delimiter) };
}
