import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionNotice } from '../../src/bot/permission-notice.js';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'permission-notice-')); });
afterEach(() => rm(root, { recursive: true, force: true }));
const start = () => new PermissionNotice(join(root, 'mark.json'), join(root, 'scopes.json'));

describe('the notice about permissions', () => {
  it('reaches who used an earlier version once, also when the first attempt fails', async () => {
    await writeFile(join(root, 'scopes.json'), '{}');
    await expect(start().tell(async () => { throw new Error('offline'); })).rejects.toThrow('offline');
    const send = vi.fn(async (_text: string) => undefined);
    await start().tell(send);
    await start().tell(send);
    expect(send).toHaveBeenCalledOnce();
    const text = send.mock.calls[0]![0];
    for (const part of ['高风险的操作 HailIt 会先来问你', '设为先询问', '/invite', '谁能指挥这台电脑', 'used to ask you', 'ask first', 'Who can direct']) expect(text).toContain(part);
  });

  it('says nothing to who starts with this version', async () => {
    const send = vi.fn(async () => undefined);
    await start().tell(send);
    await writeFile(join(root, 'scopes.json'), '{}');
    await start().tell(send);
    expect(send).not.toHaveBeenCalled();
    await access(join(root, 'mark.json'));
  });
});
