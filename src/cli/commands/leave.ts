import { resolveAppPaths, type AppPaths } from '../../config/app-paths.js';
import { beforeLogin, installedProfiles } from '../../service/before-login.js';
import { runCommand } from '../../service/command.js';
import { Linger } from '../../service/linger.js';
import { ServiceManager } from '../../service/manager.js';
import type { CommandRunner } from '../../service/types.js';
import { uninstallGuardianCommand } from './guardian.js';

export interface LeaveDeps {
  paths?: AppPaths;
  service?: (profile: string) => Pick<ServiceManager, 'readMetadata' | 'uninstall'>;
  uninstallGuardian?: () => Promise<void>;
  platform?: NodeJS.Platform;
  run?: CommandRunner;
}

/** Takes the background services off this computer; with `packaged` only those that its installer brought. */
export async function runLeave({ packaged = false }: { packaged?: boolean } = {}, deps: LeaveDeps = {}): Promise<void> {
  const { paths = resolveAppPaths(), platform = process.platform, run = runCommand } = deps;
  const service = deps.service ?? ((profile) => new ServiceManager({ profile, paths }));
  const all = await installedProfiles(paths);
  const leaving: string[] = [];
  for (const profile of all) if (!packaged || (await service(profile).readMetadata())?.packaged) leaving.push(profile);
  for (const profile of leaving) await service(profile).uninstall();
  // The others still need what they share.
  if (packaged && (leaving.length === 0 || leaving.length < all.length)) return;
  await (deps.uninstallGuardian ?? uninstallGuardianCommand)();
  if (platform === 'linux') await new Linger(paths.serviceDir, run).restore();
  if (platform === 'darwin' && await beforeLogin(paths, platform, run).enabled()) await beforeLogin(paths, platform, run).disable();
}
