import { describe, expect, it, vi } from 'vitest';
import { prepareTurn, turnBatch } from '../../src/bridge/turn-batch.js';

const message = (messageId: string, workspaceCwd = '/a') => ({ messageId, workspaceCwd });
const ids = ({ selected, deferred }: ReturnType<typeof turnBatch>) => [selected, deferred].map((messages) => messages.map(({ messageId }) => messageId));
const alone = (id: string): boolean => id.startsWith('jellit');

describe('turnBatch', () => {
  it('puts messages for one project into one turn and leaves the others for the next', () => {
    expect(ids(turnBatch([message('1'), message('2', '/b'), message('3')], alone))).toEqual([['1', '3'], ['2']]);
  });

  it('gives each task from JellIt a turn of its own, whatever waited with it', () => {
    expect(ids(turnBatch([message('jellit-1'), message('jellit-2'), message('3')], alone))).toEqual([['jellit-1'], ['jellit-2', '3']]);
    expect(ids(turnBatch([message('1'), message('jellit-2'), message('3')], alone))).toEqual([['1', '3'], ['jellit-2']]);
  });
});

describe('prepareTurn', () => {
  it('prepares nothing for work that was called off while it waited', async () => {
    const prepare = vi.fn(async (message: string) => message);
    expect(await prepareTurn(['a'], prepare, () => true)).toBeUndefined();
    expect(prepare).not.toHaveBeenCalled();
    expect(await prepareTurn(['a', 'b'], prepare, () => false)).toEqual(['a', 'b']);
  });

  it('does not begin work that was called off while it was being prepared', async () => {
    let off = false;
    expect(await prepareTurn(['a'], async () => { off = true; }, () => off)).toBeUndefined();
  });
});
