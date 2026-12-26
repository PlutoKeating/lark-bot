import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE_NAME = 'hailit';
/** What the package was called up to 0.3. Services and commands of that time still go by this name. */
export const FORMER_PACKAGE_NAME = 'lark-bot';
export const FIRST_VERSION = '0.4.0';

export interface OwnPackageInfo {
  root: string;
  version: string;
}

/** The running package: the nearest manifest of ours above this module, bundled or not. */
export function ownPackageInfo(startDir: string = dirname(fileURLToPath(import.meta.url))): OwnPackageInfo {
  for (let dir = startDir; ; dir = dirname(dir)) {
    const manifest = readManifest(join(dir, 'package.json'));
    if (manifest?.name === PACKAGE_NAME && manifest.version !== undefined) return { root: dir, version: manifest.version };
    if (dirname(dir) === dir) throw new Error(`${PACKAGE_NAME} package.json not found above ${startDir}`);
  }
}

/** Undefined when there is no manifest at this path. */
export function readManifest(path: string): { name?: string; version?: string } | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as { name?: string; version?: string };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
