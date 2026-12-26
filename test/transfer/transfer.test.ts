import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { takeIn } from '../../src/cli/commands/transfer.js';
import { resolveAppPaths, type AppPaths } from '../../src/config/app-paths.js';
import { personalFiles } from '../../src/transfer/files.js';
import { describeExport, exportAll, importAll, undoUnfinishedImport } from '../../src/transfer/transfer.js';

const roots: string[] = [];
afterEach(() => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

async function computer(files: Record<string, string | Buffer>): Promise<AppPaths> {
  const root = await mkdtemp(join(tmpdir(), 'transfer-'));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return resolveAppPaths(root);
}

const config = (...names: string[]): string => JSON.stringify({
  schemaVersion: 1, activeProfile: names[0], profiles: Object.fromEntries(names.map((name) => [name, { accounts: { appId: 'cli_x', appSecret: 's' } }])),
});
const image = Buffer.from([0xff, 0xd8, 0x00, 0x80]);
const mine = {
  'config.json': config('default', 'work'), 'fleet.json': '{}',
  'profiles/default/sessions.json': '{"会话":1}', 'profiles/default/media/a.jpg': image, 'profiles/work/archives/x.md': '# x',
  'agents/codex/sessions/a.json': '{}',
};
const machine = {
  'app/node_modules/hailit/package.json': '{}', 'service/default.env': 'PATH="/x"', 'service/default.json': '{}', 'upgrade-state.json': '{}',
  'profiles/default/logs/service.log': 'log', 'profiles/default/guardian/heartbeat.json': '{}', 'profiles/default/jellit.json': '{"privateKey":"k"}', 'agents/codex/connector/1/x.js': '',
};

describe('taking everything along', () => {
  it('brings what belongs to the person to another computer, and nothing that belongs to the first one', async () => {
    const data = await exportAll(await computer({ ...mine, ...machine }));
    expect(Object.keys((JSON.parse(gunzipSync(data).toString()) as { files: object }).files).sort()).toEqual(Object.keys(mine).sort());
    expect(describeExport(data)).toMatchObject({ bots: ['default', 'work'], jellit: true, files: 6 });
    expect(describeExport(await exportAll(await computer(mine)))).toMatchObject({ jellit: false });

    const other = await computer({ 'config.json': config('default'), 'profiles/default/roles.json': 'old', 'profiles/default/jellit.json': '{}', 'app/keep': 'x' });
    await importAll(other, data);
    for (const [path, content] of Object.entries(mine)) expect(await readFile(join(other.root, path))).toEqual(Buffer.from(content));
    // The pairing was with the bot that had this place.
    for (const gone of ['roles.json', 'jellit.json']) await expect(access(join(other.root, 'profiles/default', gone))).rejects.toThrow();
    await access(join(other.root, 'app/keep'));
    await expect(access(join(other.root, '.import-previous'))).rejects.toThrow();
  });

  const before = { 'config.json': config('default'), 'profiles/default/roles.json': 'old', 'profiles/default/jellit.json': 'pairing' };
  const kept = async (root: string): Promise<void> => {
    expect(await personalFiles(root)).toEqual(['config.json', 'profiles/default/roles.json']);
    for (const [path, content] of Object.entries(before)) expect(await readFile(join(root, path), 'utf8')).toBe(content);
    for (const left of ['.import-next', '.import-previous']) await expect(access(join(root, left))).rejects.toThrow();
  };

  it('puts everything back when an import fails halfway', async () => {
    const data = await exportAll(await computer(mine));
    // A file where the export has a directory; nothing of the person, so it is not put aside.
    const there = await computer({ ...before, 'profiles/work': 'in the way' });
    await expect(importAll(there, data)).rejects.toThrow();
    await kept(there.root);
  });

  it.each([
    ['while things were put aside', { 'config.json': before['config.json'], '.import-previous/profiles/default/roles.json': 'old', '.import-previous/profiles/default/jellit.json': 'pairing', '.import-next/config.json': '{}' }],
    ['while the new things came in', {
      'config.json': '{"new":1}', 'profiles/work/new.json': 'new', '.import-next/profiles/work/other.json': 'new', '.import-previous/complete/x': '',
      ...Object.fromEntries(Object.entries(before).map(([path, content]) => [`.import-previous/${path}`, content])),
    }],
  ])('brings back what was there after the computer went off %s', async (_when, files) => {
    const there = await computer(files);
    await expect(importAll(there, Buffer.from('x'))).rejects.toThrow('不是 HailIt 导出的');
    await undoUnfinishedImport(there);
    await kept(there.root);
  });

  it('keeps what came in when the computer went off after the last file, and imports again over an unfinished one', async () => {
    const through = await computer({ 'config.json': config('new'), '.import-previous/config.json': 'old', '.import-previous/complete/x': '' });
    await undoUnfinishedImport(through);
    expect(await readFile(through.configFile, 'utf8')).toBe(config('new'));
    const data = await exportAll(await computer(mine));
    const unfinished = await computer({ '.import-next/config.json': '{}', '.import-previous/config.json': config('default') });
    // The bot that is still there needs consent, also when it was put aside.
    await expect(takeIn(data, {}, { paths: unfinished, setup: async () => undefined })).rejects.toThrow('已经有机器人了');
    await importAll(unfinished, data);
    expect(await personalFiles(unfinished.root)).toEqual(Object.keys(mine).sort());
  });

  it('refuses files that are not an export or reach outside the data directory', async () => {
    const there = await computer({ 'config.json': config('default') });
    const forged = (files: object): Buffer => gzipSync(JSON.stringify({ format: 'hailit-export', version: 1, files }));
    await expect(importAll(there, Buffer.from('x'))).rejects.toThrow('不是 HailIt 导出的');
    for (const path of ['../evil', 'profiles/default/../../../evil', 'app/node_modules/hailit/dist/cli.js', 'service/default.env', '/etc/x', 'profiles\\..\\x']) {
      await expect(importAll(there, forged({ 'config.json': { text: '{}' }, [path]: { text: 'x' } }))).rejects.toThrow('不该出现');
    }
    expect(await readFile(there.configFile, 'utf8')).toBe(config('default'));
  });

  it('asks before it replaces, stops what runs and starts what came along', async () => {
    const data = await exportAll(await computer(mine));
    const there = await computer({ 'config.json': config('default'), 'service/default.json': '{}' });
    const stop = vi.fn();
    const setup = vi.fn(async () => undefined);
    const deps = { paths: there, setup, service: () => ({ stop, install: vi.fn() }) };
    await expect(takeIn(data, {}, deps)).rejects.toThrow('已经有机器人了');
    expect(stop).not.toHaveBeenCalled();
    await takeIn(data, { replace: true }, deps);
    expect(stop).toHaveBeenCalledOnce();
    expect(setup.mock.calls).toEqual([['default'], ['work']]);
  });
});
