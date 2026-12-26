import { spawn } from 'node:child_process';
import { resolveAppPaths } from '../../config/app-paths.js';
import { thisComputer } from '../../desktop/computer.js';
import { startDesktop } from '../../desktop/server.js';
import { fromInstaller, INSTALLER_ENV } from '../../platform/bundle.js';
import { withLoginPath } from '../../platform/login-path.js';
import { openBrowser } from '../../platform/open-browser.js';
import { ownPackageInfo } from '../../platform/own-package.js';
import { appCli, installedVersion } from '../../upgrade/app-install.js';
import { compareVersions } from '../../upgrade/versions.js';

/** The page where everything about this computer is set up, for people who do not use a terminal. */
export async function runOpen({ browser = true }: { browser?: boolean } = {}): Promise<void> {
  const paths = resolveAppPaths();
  const installed = installedVersion(paths);
  // The bots update themselves; an installer from some time ago then opens the page of the version they run.
  if (installed !== undefined && compareVersions(installed, ownPackageInfo().version) > 0) {
    const child = spawn(process.execPath, [appCli(paths), 'open', ...(browser ? [] : ['--no-browser'])], {
      stdio: 'inherit', windowsHide: true, env: { ...process.env, ...(fromInstaller(process.env) && { [INSTALLER_ENV]: '1' }) },
    });
    process.exitCode = await new Promise<number>((resolve) => { child.once('close', (code) => { resolve(code ?? 1); }); });
    return;
  }
  const desktop = await startDesktop(thisComputer(await withLoginPath(), paths), { idleMs: browser ? 60_000 : 600_000 });
  if (!browser || !await openBrowser(desktop.url)) process.stdout.write(`在浏览器里打开：${desktop.url}\n`);
  await desktop.closed;
}
