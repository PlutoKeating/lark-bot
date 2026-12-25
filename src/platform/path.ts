import { delimiter, dirname } from 'node:path';

/**
 * The `PATH` of a background service: the shell's, without the private bins
 * that npm and npx put in front of it for one command, and with Node first.
 */
export function sanitizeServicePath(
  nodeBin: string,
  inheritedPath: string | undefined = process.env.PATH,
): string {
  const entries = [dirname(nodeBin), ...(inheritedPath?.split(delimiter) ?? [])];
  const seen = new Set<string>();
  return entries
    .filter((entry) => {
      if (!entry) return false;
      const normalized = entry.replaceAll('\\', '/');
      if (
        normalized.includes('/node_modules/.bin') ||
        /\/_npx(?:\/|$)/.test(normalized)
      ) {
        return false;
      }
      if (seen.has(entry)) return false;
      seen.add(entry);
      return true;
    })
    .join(delimiter);
}

/**
 * How a POSIX service entry starts Node: looked up on `PATH`, with the Node
 * that installed the entry first. Version managers and Homebrew delete the
 * versioned directory of that Node on upgrade; the lookup then moves on to the
 * current one, where an absolute path would leave the entry dead.
 */
export function nodeLaunchCommand(nodeBin: string, inheritedPath?: string): string[] {
  return ['/usr/bin/env', `PATH=${sanitizeServicePath(nodeBin, inheritedPath)}`, 'node'];
}
