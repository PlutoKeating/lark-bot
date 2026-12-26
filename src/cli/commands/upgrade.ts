/**
 * `hailit upgrade` — the one-command thorough-upgrade path.
 *
 * From any previously installed version a single command brings the
 * installation up to date:
 *
 *   1. the installed copy that every bot of this data directory runs,
 *   2. the safety-net guardian (idempotent reinstall + service restart),
 *   3. post-upgrade verification (doctor checks).
 *
 * Running instances are handled safely: by default the command only *warns*
 * and prints the restart command; `--restart` additionally restarts the
 * guardian service and the bots. Config, sessions, archives and credentials
 * under `~/.lark-bot` are never touched. Every change is recorded in
 * `~/.lark-bot/upgrade-state.json` so `--rollback` can deterministically
 * reinstall the previous version.
 */

import { BotFleetStore } from '../../bot/fleet-store.js';
import { resolveAppPaths, type AppPaths } from '../../config/app-paths.js';
import { loadRuntimeEnv } from '../../config/env.js';
import { guardianStatePath, loadGuardianState, newGuardianState } from '../../guardian/state.js';
import { installGuardian, resolveGuardianCliEntry, uninstallGuardian } from '../../guardian/install.js';
import { PACKAGE_NAME } from '../../platform/own-package.js';
import { installApp, installedVersion, packageSpec } from '../../upgrade/app-install.js';
import { detectUpgradeState, type UpgradeDetection } from '../../upgrade/detect.js';
import {
  restartGuardianService,
  restartProfileProcess,
} from '../../upgrade/service.js';
import { readServiceEnv, withoutBotSettings } from '../../service/env-snapshot.js';
import { restartInstalledProfileService, type ManagedServiceRestartResult } from '../../service/integration.js';
import {
  loadUpgradeState,
  saveUpgradeState,
  upgradeStatePath,
  type UpgradeRecord,
} from '../../upgrade/state.js';
import { compareVersions, fetchNpmLatestVersion } from '../../upgrade/versions.js';
import { latestPublishedVersion } from '../../upgrade/npm.js';
import { runDoctorChecks } from './doctor.js';

export interface UpgradeOptions {
  /** Bot that doctor checks and a new guardian watches (default `default`); the package serves every bot. */
  profile?: string;
  /** Report-only mode: print versions / running state, change nothing. */
  check?: boolean;
  /** Skip the interactive confirmation. Non-TTY runs fail closed without it. */
  yes?: boolean;
  /** Upgrade the guardian too (default true; `--no-guardian` opts out). */
  guardian?: boolean;
  /** Restart the guardian service and the running bots after upgrading. */
  restart?: boolean;
  /** Reinstall the previously recorded version instead of the latest. */
  rollback?: boolean;
  /** Proceed with the running package version when npm latest is unreachable. */
  force?: boolean;
  /** Explicit package spec override (advanced / tests). */
  packageSpec?: string;

  // Test seams -------------------------------------------------------------
  env?: NodeJS.ProcessEnv;
  /** Root for the guardian service entry (tests; defaults to homedir). */
  guardianRoot?: string;
  output?: (text: string) => void;
  confirmFn?: (prompt: string) => Promise<boolean>;
  fetchLatestFn?: typeof fetchNpmLatestVersion;
  installGuardianFn?: typeof installGuardian;
  uninstallGuardianFn?: typeof uninstallGuardian;
  restartGuardianFn?: typeof restartGuardianService;
  restartProfileFn?: typeof restartProfileProcess;
  restartServiceFn?: typeof restartInstalledProfileService;
  installFn?: typeof installApp;
  runDoctorFn?: typeof runDoctorChecks;
  listProcessesFn?: typeof import('../../guardian/process.js').listProcesses;
}

/** The first release came without a guardian: going back to it takes the guardian along. */
const LAST_WITHOUT_GUARDIAN = '0.1.0';

const fetchLatest = (name: string): Promise<string | undefined> => latestPublishedVersion(name, fetchNpmLatestVersion);

interface Target {
  version: string;
  spec: string;
}

function write(
  out: (text: string) => void,
  text: string,
): void {
  out(text);
}

async function defaultConfirm(prompt: string): Promise<boolean> {
  // Fail closed: non-interactive runs must pass --yes to change anything.
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  const { createInterface } = await import('node:readline');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(`${prompt} [y/N] `, (answer) => {
      rl.close();
      resolve(/^y(?:es)?$/i.test(answer.trim()));
    });
  });
}

/** What this process was started with belongs to the bot it updates for; every other bot keeps its own. */
async function envOfOtherBot(paths: AppPaths, profile: string, source: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  return { ...withoutBotSettings(source), ...await readServiceEnv(paths.serviceEnvFile(profile)) };
}

async function resolveTarget(
  options: UpgradeOptions,
  detection: UpgradeDetection,
  paths: AppPaths,
  out: (text: string) => void,
): Promise<Target | undefined> {
  const own = detection.own;
  if (options.rollback) {
    const state = await loadUpgradeState(upgradeStatePath(paths.root));
    if (!state?.lastUpgrade) {
      write(out, '没有可回滚的已记录升级（upgrade-state.json 缺失或为空）。\n');
      return undefined;
    }
    const from = state.lastUpgrade.fromVersion;
    if (from === 'none') {
      write(out, '无法回滚：未记录到上一个版本（首次安装无回滚目标）。\n');
      return undefined;
    }
    if (
      detection.installed !== undefined &&
      compareVersions(detection.installed, from) <= 0
    ) {
      write(out, `已处于（或早于）回滚目标版本 ${from}，无需回滚。\n`);
      return undefined;
    }
    return { version: from, spec: packageSpec(from) };
  }

  if (options.packageSpec) {
    const at = options.packageSpec.lastIndexOf('@');
    const version =
      at > 0 ? options.packageSpec.slice(at + 1) : undefined;
    if (!version) {
      write(out, `--package 需要 name@version 形式（收到：${options.packageSpec}）。\n`);
      return undefined;
    }
    return { version, spec: options.packageSpec };
  }

  const latest = await (options.fetchLatestFn ?? fetchLatest)(
    PACKAGE_NAME,
  );
  if (!latest) {
    if (options.force) {
      write(
        out,
        '⚠️ 无法获取 npm 最新版本（可能离线）；--force 已指定，将按当前运行版本重新安装。\n',
      );
      return { version: own.version, spec: packageSpec(own.version) };
    }
    write(
      out,
      '无法获取 npm 最新版本（registry 暂时不可用或响应异常）。请稍后重试；' +
        '也可用 --package <name>@<版本> 指定目标版本，或 --force 以当前版本继续。\n',
    );
    return undefined;
  }
  return { version: latest, spec: packageSpec(latest) };
}

function reportVersions(
  out: (text: string) => void,
  detection: UpgradeDetection,
  latest: string | undefined,
): void {
  write(out, 'hailit upgrade\n');
  write(
    out,
    `运行中 CLI 版本: ${detection.own.version}\n`,
  );
  write(
    out,
    `已安装: ${detection.installed ?? '未安装'}\n`,
  );
  write(out, `npm 最新: ${latest ?? '未知（离线？）'}\n`);
  for (const bot of detection.bots) {
    write(out, `机器人 ${bot.profile}: ${bot.process ? `运行中 (pid ${bot.process.pid})` : '未运行'}\n`);
  }
  write(
    out,
    `guardian: ${detection.guardian.installed ? '已安装' : '未安装'}${
      detection.guardian.running ? ' / 运行中' : ' / 未运行'
    }\n`,
  );
  write(
    out,
    `${detection.profile} 心跳: ${detection.heartbeatFresh ? '新鲜' : '过期/无'}\n`,
  );
}

export async function runUpgrade(options: UpgradeOptions = {}): Promise<void> {
  const out = options.output ?? ((text: string) => process.stdout.write(text));
  const source = options.env ?? process.env;
  const env = loadRuntimeEnv(source);
  const paths = resolveAppPaths(env.home);
  const profile = options.profile ?? (await loadGuardianState(guardianStatePath(paths.root), newGuardianState())).profile;
  const stateFile = upgradeStatePath(paths.root);
  const confirm = options.confirmFn ?? defaultConfirm;
  const fleet = new BotFleetStore(paths.fleetFile);
  await fleet.load();

  const detection = await detectUpgradeState({
    paths,
    profile,
    otherProfiles: fleet.list().map(({ name }) => name).filter((name) => name !== profile),
    ...(options.guardianRoot ? { guardianRoot: options.guardianRoot } : {}),
    ...(options.listProcessesFn ? { listProcessesFn: options.listProcessesFn } : {}),
  });
  const { own, installed } = detection;

  // --check: report-only.
  if (options.check) {
    const latest = await (options.fetchLatestFn ?? fetchLatest)(PACKAGE_NAME);
    reportVersions(out, detection, latest);
    const doctor = await (options.runDoctorFn ?? runDoctorChecks)({ profile, version: own.version });
    for (const line of doctor.lines) write(out, `${line}\n`);
    if (doctor.critical) {
      write(out, '⚠️ doctor 检查存在关键问题，升级前请先排查。\n');
    }
    return;
  }

  if (installed === undefined) throw new Error('还没有安装。请先运行 npx hailit@latest setup。');
  const target = await resolveTarget(options, detection, paths, out);
  if (!target) return;

  const packageChanged = compareVersions(target.version, installed) !== 0;
  const supported = compareVersions(target.version, LAST_WITHOUT_GUARDIAN) > 0;
  const guardian = options.guardian !== false && supported;
  const guardianMissing = guardian && !detection.guardian.installed;

  // Nothing to do?
  if (!packageChanged && !guardianMissing && !options.force && !options.packageSpec && !options.restart) {
    reportVersions(out, detection, target.version);
    write(out, `✅ ${PACKAGE_NAME} 已是最新（${installed}），guardian 状态正常，无需升级。\n`);
    return;
  }

  reportVersions(out, detection, target.version);
  const changeLines: string[] = [];
  if (packageChanged) {
    changeLines.push(`  • 包本体: ${installed} → ${target.version}`);
  }
  if (guardian) {
    changeLines.push(
      `  • guardian: ${detection.guardian.installed ? '重新安装并重启服务' : '安装服务'}`,
    );
  }
  if (options.restart) {
    changeLines.push('  • 重启: 将重启 guardian 服务与机器人');
  }
  write(out, `即将执行：\n${changeLines.join('\n')}\n`);

  if (!options.yes) {
    const ok = await confirm('确认执行上述升级？');
    if (!ok) {
      write(out, '已取消，未做任何更改。\n');
      return;
    }
  }

  const startedAt = new Date().toISOString();
  const running = detection.bots.filter((bot) => bot.process !== undefined);

  // 1. The installed copy. A failed attempt leaves the working one in place.
  if (packageChanged) {
    write(out, `正在安装 ${target.spec}...\n`);
    await (options.installFn ?? installApp)(paths, target.spec, { env: source });
    if (installedVersion(paths) !== target.version) {
      throw new Error(`安装结束了，但装好的不是 ${target.spec}（现在是 ${installedVersion(paths) ?? '未安装'}）。`);
    }
    write(out, `✅ 包本体已更新到 ${target.version}。\n`);
  } else {
    write(out, `包本体无需变更（已安装 ${installed}）。\n`);
  }

  // 2. Guardian: idempotent reinstall (rewrites the service entry to the new
  //    cli.js) then restart so the resident process runs the new code.
  if (guardian) {
    const install = options.installGuardianFn ?? installGuardian;
    // An installed guardian goes on watching the bot it was set up for.
    const result = await install({ env, ...(detection.guardian.installed ? {} : { profile }) });
    for (const message of result.messages) write(out, `${message}\n`);
    if (result.ok) {
      if (options.restart) {
        const restart = options.restartGuardianFn ?? restartGuardianService;
        const restarted = await restart(process.platform, {});
        write(out, `${restarted.message}\n`);
        if (!restarted.ok) write(out, '提示：可稍后手动执行 npx hailit@latest guardian status 检查。\n');
      } else {
        write(
          out,
          '提示：guardian 服务已更新，但仍在运行旧代码；如需立即生效请加 --restart 重跑。\n',
        );
      }
    } else {
      write(out, '注意：guardian 服务未完全启用，请按上方提示手动处理；可稍后重跑 npx hailit@latest guardian install。\n');
    }
  } else if (supported) {
    write(out, '已跳过 guardian（--no-guardian）。\n');
  } else if (detection.guardian.installed) {
    // The repair in safe mode runs below the guardian and would end with it, so only --restart removes it.
    if (options.restart) {
      const removed = await (options.uninstallGuardianFn ?? uninstallGuardian)({ env });
      for (const message of removed.messages) write(out, `${message}\n`);
    } else {
      write(out, `${target.version} 还没有 guardian；机器人恢复后请执行 npx hailit@latest guardian uninstall。\n`);
    }
  }

  // 3. Record the change before verification/restart. A channel-triggered
  //    worker can live in a bot's systemd cgroup and therefore be terminated
  //    by the final restart; rollback evidence must be durable before that
  //    intentional self-termination point.
  let record: UpgradeRecord | undefined;
  if (packageChanged) {
    record = {
      at: startedAt,
      fromVersion: installed,
      toVersion: target.version,
      profile,
      packageSpec: target.spec,
      guardianInstalled: guardian,
      pendingRestart: running.length > 0,
    };
    await saveUpgradeState(stateFile, { schemaVersion: 1, lastUpgrade: record });
    write(out, '已记录升级状态（回滚命令：npx hailit@latest upgrade --rollback --restart）。\n');
  } else {
    // The worker of an in-chat update records the change when it replaces the package.
    const last = (await loadUpgradeState(stateFile))?.lastUpgrade;
    if (last?.pendingRestart && last.toVersion === installed) record = last;
  }

  // 4. Verify before the final restart for the same reason: a service
  //    controller may kill this caller's entire cgroup.
  write(out, '\n--- 升级后验证（doctor）---\n');
  const doctor = await (options.runDoctorFn ?? runDoctorChecks)({ profile, version: target.version });
  for (const line of doctor.lines) write(out, `${line}\n`);
  if (doctor.critical) {
    write(out, '⚠️ doctor 检查发现关键问题，请运行 npx hailit@latest doctor 排查。\n');
  } else {
    write(out, '✅ 升级后验证通过。\n');
  }

  // 5. Optional restart is deliberately last, and the bot this upgrade was
  //    asked for is the last of them.
  if (options.restart) {
    const failed: string[] = [];
    for (const bot of detection.bots) {
      const env = bot.profile === profile ? source : await envOfOtherBot(paths, bot.profile, source);
      if (bot.process) {
        const restarted = await (options.restartProfileFn ?? restartProfileProcess)(bot.profile, {
          cliEntry: resolveGuardianCliEntry(paths),
          env,
        });
        write(out, `${restarted.message}\n`);
        if (!restarted.ok) failed.push(bot.profile);
        continue;
      }
      // A service that no longer starts has no process to find; it is brought
      // back here unless the user stopped it. The upgrade itself is done by now.
      const service = await (options.restartServiceFn ?? restartInstalledProfileService)(bot.profile, { env })
        .catch((error: unknown): ManagedServiceRestartResult => ({
          installed: true,
          restarted: false,
          detail: error instanceof Error ? error.message : String(error),
        }));
      if (service.installed && !service.suppressed) {
        write(out, service.restarted
          ? `已重新启动后台服务（${bot.profile}）。\n`
          : `⚠️ 后台服务未能启动：${service.detail}。请运行 npx hailit@latest service logs --profile ${bot.profile} 查看原因。\n`);
      }
    }
    if (failed.length > 0) {
      throw new Error(`新版本已装好，但没能重启：${failed.join('、')}。`);
    }
    if (record?.pendingRestart) {
      await saveUpgradeState(stateFile, { schemaVersion: 1, lastUpgrade: { ...record, pendingRestart: false } });
    }
  } else if (running.length > 0) {
    write(out, '⚠️ 这些机器人还在运行旧版本，重启后才会加载新版本：\n');
    for (const bot of running) {
      write(out, `    npx hailit@latest service restart --profile ${bot.profile}（pid ${bot.process!.pid}）\n`);
    }
    write(out, '（升级不会中断运行中的会话；配置/会话/凭据均不受影响。）\n');
  }
}
