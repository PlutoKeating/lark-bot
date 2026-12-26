import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import type { CommandRunner } from './types.js';

export async function must(run: ReturnType<CommandRunner>): Promise<void> {
  const { code, stderr, stdout } = await run;
  if (code !== 0) throw new Error(stderr.trim() || stdout.trim() || `exit ${code}`);
}

/** Lets the services of the user run from the start of the computer. Remembers whether HailIt turned it on, to leave it as it was. */
export class Linger {
  private readonly mark: string;

  constructor(serviceDir: string, private readonly run: CommandRunner) {
    this.mark = join(serviceDir, 'linger');
  }

  async enabled(): Promise<boolean> {
    const { code, stdout } = await this.run('loginctl', ['show-user', userInfo().username, '--property=Linger', '--value']);
    return code === 0 && stdout.trim() === 'yes';
  }

  async enable(): Promise<void> {
    if (await this.enabled()) return;
    await must(this.run('loginctl', ['enable-linger']));
    await mkdir(join(this.mark, '..'), { recursive: true });
    await writeFile(this.mark, '');
  }

  async disable(): Promise<void> {
    await must(this.run('loginctl', ['disable-linger']));
    await rm(this.mark, { force: true });
  }

  /** The way it was before HailIt. */
  async restore(): Promise<void> {
    if (existsSync(this.mark)) await this.disable();
  }
}
