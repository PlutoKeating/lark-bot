import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { AppPaths } from '../config/app-paths.js';
import { ownPackageInfo } from '../platform/own-package.js';
import { belongsToPerson, isPairing, pack, personalFiles, unpack, type PackedFile } from './files.js';

const FORMAT = 'hailit-export';
const FORMAT_VERSION = 1;

interface Export {
  format: typeof FORMAT;
  version: number;
  app: string;
  createdAt: string;
  /** Whether a bot was paired with JellIt, which stays behind. */
  jellit?: true;
  files: Record<string, PackedFile>;
}

export interface ExportSummary {
  createdAt: string;
  bots: string[];
  /** JellIt has to be connected again. */
  jellit: boolean;
  files: number;
}

export class TransferError extends Error {}

/** Everything a person needs to go on somewhere else, in one file. It holds the secret of their Feishu app. */
export async function exportAll(paths: AppPaths, now = new Date()): Promise<Buffer> {
  const files: Export['files'] = {};
  for (const path of await personalFiles(paths.root)) files[path] = await pack(join(paths.root, path));
  if (files['config.json'] === undefined) throw new TransferError('这台电脑上还没有可以带走的东西。');
  const paired = (await personalFiles(paths.root, isPairing)).length > 0;
  const content: Export = {
    format: FORMAT, version: FORMAT_VERSION, app: ownPackageInfo().version, createdAt: now.toISOString(), ...(paired ? { jellit: true } : {}), files,
  };
  return gzipSync(JSON.stringify(content));
}

export function exportFileName(now = new Date()): string {
  return `hailit-${now.toISOString().slice(0, 10)}.hailit`;
}

function open(data: Buffer): Export {
  let content: Partial<Export>;
  try {
    content = JSON.parse(gunzipSync(data).toString('utf8')) as Partial<Export>;
  } catch {
    throw new TransferError('这个文件不是 HailIt 导出的，或者没有传完整。');
  }
  if (content.format !== FORMAT || typeof content.files !== 'object') throw new TransferError('这个文件不是 HailIt 导出的。');
  if (content.version! > FORMAT_VERSION) throw new TransferError('这个文件来自更新的 HailIt，请先更新这台电脑上的。');
  // Nothing in a file somebody handed over may land outside the data directory or replace the program.
  const stray = Object.keys(content.files!).find((path) => !belongsToPerson(path));
  if (stray !== undefined || content.files!['config.json'] === undefined) throw new TransferError('这个文件里有不该出现的内容，没有导入。');
  return content as Export;
}

export function describeExport(data: Buffer): ExportSummary {
  const { createdAt, files, jellit = false } = open(data);
  const config = JSON.parse(unpack(files['config.json']!).toString('utf8')) as { profiles?: Record<string, unknown> };
  return { createdAt, bots: Object.keys(config.profiles ?? {}), jellit, files: Object.keys(files).length };
}

async function move(from: string, to: string, path: string): Promise<void> {
  await mkdir(dirname(join(to, path)), { recursive: true });
  await rename(join(from, path), join(to, path));
}

const places = ({ root }: AppPaths) => {
  const previous = join(root, '.import-previous');
  // Exists once everything there was has been put aside, so whatever lies in its place came from the export.
  return { root, next: join(root, '.import-next'), previous, aside: join(previous, 'complete') };
};

const replaced = (path: string): boolean => belongsToPerson(path) || isPairing(path);

/** Brings back what an import had put aside when it failed, or when the computer went off in the middle of it. */
export async function undoUnfinishedImport(paths: AppPaths): Promise<void> {
  const { root, next, previous, aside } = places(paths);
  // Without anything left to bring in, the import was through and had only to clean up.
  if (existsSync(next)) {
    if (existsSync(aside)) for (const path of await personalFiles(root, replaced)) await rm(join(root, path), { force: true });
    for (const path of await personalFiles(previous, replaced)) await move(previous, root, path);
    await rm(next, { recursive: true, force: true });
  }
  await rm(previous, { recursive: true, force: true });
}

/** Puts an export in the place of what is there. The bots must not run meanwhile. */
export async function importAll(paths: AppPaths, data: Buffer): Promise<void> {
  const { files } = open(data);
  await undoUnfinishedImport(paths);
  const { root, next, previous, aside } = places(paths);
  for (const [path, file] of Object.entries(files)) {
    await mkdir(dirname(join(next, path)), { recursive: true });
    await writeFile(join(next, path), unpack(file), { mode: 0o600 });
  }
  try {
    for (const path of await personalFiles(root, replaced)) await move(root, previous, path);
    await mkdir(aside, { recursive: true });
    for (const path of Object.keys(files)) await move(next, root, path);
  } catch (error) {
    await undoUnfinishedImport(paths);
    throw error;
  }
  await rm(next, { recursive: true, force: true });
  await rm(previous, { recursive: true, force: true });
}
