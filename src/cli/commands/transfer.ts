import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { resolveAppPaths, type AppPaths } from '../../config/app-paths.js';
import { ConfigStore } from '../../config/profile-store.js';
import { installedProfiles } from '../../service/before-login.js';
import { ServiceManager } from '../../service/manager.js';
import { describeExport, exportAll, exportFileName, importAll, TransferError, undoUnfinishedImport, type ExportSummary } from '../../transfer/transfer.js';
import { runSetup } from './setup.js';

const print = (text: string): void => { process.stdout.write(text); };

export async function runExport(target: string | undefined): Promise<void> {
  const file = resolve(target ?? exportFileName());
  const data = await exportAll(resolveAppPaths());
  await writeFile(file, data, { mode: 0o600, flag: 'wx' });
  print(`已导出到 ${file}\n里面有机器人的密钥，请像保管密码一样保管它。\n${describeExport(data).jellit ? 'JellIt 的配对不在里面，换过去以后要重新接一次。\n' : ''}`);
}

export interface ImportDeps {
  paths?: AppPaths;
  service?: (profile: string) => Pick<ServiceManager, 'stop' | 'install'>;
  setup?: (profile: string) => Promise<void>;
}

/** Stops the bots of this computer, puts the export in their place and starts those that came with it. */
export async function takeIn(data: Buffer, { replace = false }: { replace?: boolean } = {}, deps: ImportDeps = {}): Promise<ExportSummary> {
  const paths = deps.paths ?? resolveAppPaths();
  const service = deps.service ?? ((profile) => new ServiceManager({ profile, paths }));
  const summary = describeExport(data);
  await undoUnfinishedImport(paths);
  const store = new ConfigStore(paths.configFile);
  if (Object.keys((await store.load()).profiles).length > 0 && !replace) {
    throw new TransferError('这台电脑上已经有机器人了。导入会换掉它的会话与设置，确定的话请选择替换。');
  }
  for (const profile of await installedProfiles(paths)) await service(profile).stop();
  await importAll(paths, data);
  for (const profile of summary.bots) await (deps.setup ?? ((name) => runSetup({ profile: name })))(profile);
  return summary;
}

export async function runImport(file: string, options: { replace?: boolean }): Promise<void> {
  const { bots, jellit } = await takeIn(await readFile(resolve(file)), options);
  print(`已导入 ${bots.length} 个机器人：${bots.join('、')}。\n原来那台电脑上的 HailIt 请停掉，同一个机器人只能在一台电脑上运行。\n${jellit ? 'JellIt 要重新接一次：在 JellIt 的设置里点「接上 HailIt」，把它给的内容发给机器人。\n' : ''}`);
}
