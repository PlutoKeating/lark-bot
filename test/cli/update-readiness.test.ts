import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

describe('bridge readiness ordering', () => {
  it('serves the tools before the first message and reports an update once the chat is served', async () => {
    const source = await readFile(new URL('../../src/cli/commands/run.ts', import.meta.url), 'utf8');
    const tools = source.indexOf('await toolServer.start()');
    const channel = source.indexOf('await startChannel(');
    const heartbeat = source.indexOf('const heartbeat = startHeartbeat(');
    const report = source.indexOf('updateHandoff.reconcile(runningVersion)');

    expect(tools).toBeGreaterThan(0);
    expect(channel).toBeGreaterThan(tools);
    expect(heartbeat).toBeGreaterThan(channel);
    expect(report).toBeGreaterThan(heartbeat);
  });
});
