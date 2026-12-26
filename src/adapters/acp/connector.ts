import { existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { captureOutput } from '../../platform/capture-output.js';
import { withFileLock } from '../../platform/file-lock.js';
import { npmCommand, npmRoutes } from '../../upgrade/npm.js';

/** The program that lets an agent without an ACP entry of its own speak the protocol. */
export interface Connector {
  package: string;
  version: string;
  /** Its entry file inside the package. */
  entry: string;
}

const INSTALL_TIMEOUT_MS = 10 * 60_000;

/** Install the connector once per version, without the copy of the agent it would bring along; returns its entry file. */
export async function installConnector(connector: Connector, stateDir: string): Promise<string> {
  const target = join(stateDir, 'connector', connector.version);
  const entry = join(target, 'node_modules', connector.package, connector.entry);
  if (existsSync(entry)) return entry;
  await mkdir(join(stateDir, 'connector'), { recursive: true });
  await withFileLock(`${target}.lock`, '另一个 lark-bot 正在安装连接件，请等它完成', async () => {
    if (existsSync(entry)) return;
    const next = `${target}.next`;
    const { command, prefix } = npmCommand();
    let problem = '';
    for (const { registryArgs, env } of npmRoutes()) {
      await rm(next, { recursive: true, force: true });
      await mkdir(next, { recursive: true });
      const { code, stderr } = await captureOutput(command, [
        ...prefix, 'install', '--prefix', next, '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund', ...registryArgs,
        `${connector.package}@${connector.version}`,
      ], INSTALL_TIMEOUT_MS, { cwd: next, env, umask: 0o077 });
      if (code === 0) {
        await rm(target, { recursive: true, force: true });
        await rename(next, target);
        return;
      }
      problem = stderr.trim().slice(-300);
    }
    await rm(next, { recursive: true, force: true });
    throw new Error(`连接件没有装上 / The connector could not be installed: ${problem}`);
  });
  return entry;
}
