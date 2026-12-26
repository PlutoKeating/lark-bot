import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { ownPackageInfo } from './own-package.js';

/** Set for a newer copy that takes over from the program of an installer. */
export const INSTALLER_ENV = 'HAILIT_INSTALLER';

/**
 * An installer brings Node and a complete copy of the package, so a new computer needs neither npm nor a
 * download. Returns the directory that holds `node_modules`, or nothing for a package installed any other way.
 */
export function bundledApp(root: string = ownPackageInfo().root): string | undefined {
  const modules = dirname(root);
  const app = dirname(modules);
  return basename(modules) === 'node_modules' && existsSync(join(app, 'bundle.json')) ? app : undefined;
}

/** What is set up now belongs to the installer and goes along with it. */
export function fromInstaller(env: NodeJS.ProcessEnv): boolean {
  return bundledApp() !== undefined || env[INSTALLER_ENV] === '1';
}
