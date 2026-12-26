import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * What belongs to the person: bots, their settings, sessions, archives and received files. Left behind is what
 * belongs to this computer or can be made again: the installed package, service entries, locks, logs, connectors, and the
 * pairing with JellIt, whose keys two computers cannot share.
 */
export function belongsToPerson(path: string): boolean {
  const parts = path.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..' || /[\\:\0]|\.(?:lock|tmp)$/u.test(part))) return false;
  if (parts.length === 1) return ['config.json', 'fleet.json', 'handoffs.json'].includes(path);
  if (parts[0] === 'agents') return parts.length > 2 && !['connector', 'node_modules'].includes(parts[2]!);
  if (parts[0] !== 'profiles' || parts.length < 3) return false;
  return !['logs', 'guardian', 'update.json', 'restart.json', 'restart.log', 'jellit.json'].includes(parts[2]!);
}

/** The bot of this profile is paired with JellIt; the pairing ends when another bot takes its place. */
export function isPairing(path: string): boolean {
  return /^profiles\/[^/]+\/jellit\.json$/u.test(path);
}

/** Every such file below `root`, with `/` between directories on every system. */
export async function personalFiles(root: string, belongs: (path: string) => boolean = belongsToPerson): Promise<string[]> {
  const found: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(join(root, directory), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries) {
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (path === 'agents' || path === 'profiles' || path.split('/').length === 2 || belongs(path)) await walk(path);
      } else if (entry.isFile() && belongs(path)) found.push(path);
    }
  };
  await walk('');
  return found.sort();
}

/** Text stays readable in the export; everything else is encoded. */
export type PackedFile = { text: string } | { base64: string };

export async function pack(file: string): Promise<PackedFile> {
  const data = await readFile(file);
  const text = data.toString('utf8');
  return Buffer.from(text, 'utf8').equals(data) ? { text } : { base64: data.toString('base64') };
}

export function unpack(file: PackedFile): Buffer {
  return 'text' in file ? Buffer.from(file.text, 'utf8') : Buffer.from(file.base64, 'base64');
}
