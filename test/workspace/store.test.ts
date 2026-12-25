import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkspaceStore } from '../../src/workspace/store.js';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'lark-bot-workspace-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('WorkspaceStore', () => {
  it('keeps projects over a restart, for the topics and members of their groups too', async () => {
    const path = join(root, 'workspaces.json');
    const store = new WorkspaceStore(path);
    store.bindProject({ chatId: 'oc-web', name: 'web', cwd: '/work/web', members: ['ou'], lastOpened: 5 });
    store.bindProject({ chatId: 'oc-project', name: 'shop', cwd: '/work/shop', members: ['ou'], lastOpened: 9 });
    await store.flush();

    const reloaded = new WorkspaceStore(path);
    await reloaded.load();
    expect(['oc-project', 'oc-project:omt-1', 'oc-project:member:ou'].map((scope) => reloaded.cwdFor(scope)))
      .toEqual(['/work/shop', '/work/shop', '/work/shop']);
    expect(reloaded.cwdFor('oc-other')).toBeUndefined();
    expect(reloaded.knownProjects()).toEqual([{ name: 'shop', cwd: '/work/shop' }, { name: 'web', cwd: '/work/web' }]);
  });

  it('tells projects with the same directory name apart', () => {
    const store = new WorkspaceStore(':memory:');
    store.bindProject({ chatId: 'a', name: 'api', cwd: '/work/api', members: ['ou'], lastOpened: 1 });
    store.bindProject({ chatId: 'b', name: 'api', cwd: '/home/api', members: ['ou'], lastOpened: 2 });
    expect(store.knownProjects().map(({ name }) => name)).toEqual(['home/api', 'work/api']);
    store.bindProject({ chatId: 'c', name: 'api', cwd: '/other/work/api', members: ['ou'], lastOpened: 3 });
    expect(store.knownProjects().map(({ name }) => name)).toEqual(['other/work/api', 'home/api', '/work/api']);
  });
});
