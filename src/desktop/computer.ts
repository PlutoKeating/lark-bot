import { toDataURL } from 'qrcode';
import { findAgents } from '../cli/commands/doctor.js';
import { runSetup } from '../cli/commands/setup.js';
import { takeIn } from '../cli/commands/transfer.js';
import { uninstallGuardianCommand } from '../cli/commands/guardian.js';
import { runUpgrade } from '../cli/commands/upgrade.js';
import { BotFleetStore } from '../bot/fleet-store.js';
import { resolveAppPaths, type AppPaths } from '../config/app-paths.js';
import { loadRuntimeEnv } from '../config/env.js';
import { ConfigStore } from '../config/profile-store.js';
import { ownPackageInfo } from '../platform/own-package.js';
import { beforeLogin, installedProfiles } from '../service/before-login.js';
import { ServiceManager } from '../service/manager.js';
import { exportAll } from '../transfer/transfer.js';
import { installedVersion, packageSpec } from '../upgrade/app-install.js';
import { compareVersions } from '../upgrade/versions.js';
import type { DesktopDeps } from './server.js';

const silent = (): void => {};

/** What the desktop page shows of this computer and does on it. */
export function thisComputer(env: NodeJS.ProcessEnv = process.env, paths: AppPaths = resolveAppPaths()): DesktopDeps {
  const service = (profile: string): ServiceManager => new ServiceManager({ profile, env, paths });
  const version = ownPackageInfo().version;
  return {
    version,
    async bots() {
      const [store, fleet] = [new ConfigStore(paths.configFile), new BotFleetStore(paths.fleetFile)];
      const [{ profiles }] = await Promise.all([store.load(), fleet.load()]);
      const services = await installedProfiles(paths);
      return Promise.all(Object.keys(profiles).map(async (name) => ({
        name: fleet.get(name)?.botName ?? (name === 'default' ? 'HailIt' : name),
        profile: name,
        running: services.includes(name) && (await service(name).status()).state === 'running',
      })));
    },
    agents: async () => (await findAgents(loadRuntimeEnv(env), paths)).map(({ name, ok, homepage }) => ({ name, ok, homepage })),
    early: () => beforeLogin().enabled(),
    setEarly: (on) => on ? beforeLogin().enable() : beforeLogin().disable(),
    async newer() {
      const installed = installedVersion(paths);
      return installed !== undefined && compareVersions(version, installed) > 0;
    },
    async update() {
      await runUpgrade({ env, yes: true, restart: true, packageSpec: packageSpec(version), output: silent });
    },
    async setup(show) {
      await runSetup({}, {
        env, output: silent, onStep: show.step,
        onboarding: { print: silent, renderQr: (url) => { void toDataURL(url, { width: 480, margin: 1 }).then((image) => show.code(image, url)); } },
      });
    },
    async control(profile, action) {
      if (!(await installedProfiles(paths)).includes(profile)) await service(profile).install();
      else await service(profile)[action]();
    },
    exported: () => exportAll(paths),
    async imported(data, replace) {
      await takeIn(data, { replace }, { paths, setup: (profile) => runSetup({ profile }, { env, output: silent }) });
    },
    async leave() {
      for (const profile of await installedProfiles(paths)) await service(profile).uninstall();
      await uninstallGuardianCommand();
      if (process.platform === 'darwin' && await beforeLogin().enabled()) await beforeLogin().disable();
    },
  };
}
