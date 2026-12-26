import { spawn } from 'node:child_process';

export function browserCommand(url: string, platform: NodeJS.Platform = process.platform): [string, string[]] {
  switch (platform) {
    case 'darwin': return ['open', [url]];
    case 'win32': return ['rundll32', ['url.dll,FileProtocolHandler', url]];
    default: return ['xdg-open', [url]];
  }
}

/** Resolves to false when there is nothing to open it with. */
export async function openBrowser(url: string): Promise<boolean> {
  const [command, args] = browserCommand(url);
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.once('error', () => resolve(false));
    child.once('spawn', () => { child.unref(); resolve(true); });
  });
}
