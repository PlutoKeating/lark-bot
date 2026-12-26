import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { latestPublishedVersion, npmCommand, npmRoutes } from '../../src/upgrade/npm.js';

describe('npmRoutes', () => {
  it('starts with the user\'s own npm configuration, then asks the official registry', () => {
    expect(npmRoutes({}).map(({ registryArgs }) => registryArgs)).toEqual([
      [], ['--registry', 'https://registry.npmjs.org'], [],
    ]);
  });

  it('stays on the pinned registry', () => {
    for (const { registryArgs } of npmRoutes({ LARK_BOT_UPGRADE_REGISTRY: ' https://mirror.test ' })) {
      expect(registryArgs).toEqual(['--registry', 'https://mirror.test']);
    }
  });

  it('gives npm the remembered proxy, and does without it at last', () => {
    const [first, second, last] = npmRoutes({ LARK_BOT_UPGRADE_PROXY: 'http://127.0.0.1:1' });
    for (const route of [first, second]) {
      expect(route?.env).toMatchObject({ npm_config_https_proxy: 'http://127.0.0.1:1' });
      expect(route?.env).not.toHaveProperty('HTTPS_PROXY');
    }
    expect(last?.env).toEqual({ LARK_BOT_UPGRADE_PROXY: 'http://127.0.0.1:1' });
  });
});

describe('npmCommand', () => {
  it('avoids the .cmd shim Node refuses to spawn on Windows', () => {
    expect(npmCommand('linux', '/nowhere/bin/node')).toEqual({ command: 'npm', prefix: [] });
    expect(npmCommand('win32', '/node/node.exe')).toEqual({
      command: '/node/node.exe', prefix: [join('/node', 'node_modules', 'npm', 'bin', 'npm-cli.js')],
    });
  });
});

describe('latestPublishedVersion', () => {
  it('asks npm only when the direct lookup fails', async () => {
    const run = vi.fn().mockResolvedValue({ code: 0, stdout: '1.2.3\n', stderr: '' });
    await expect(latestPublishedVersion('bot', async () => '1.2.4', run)).resolves.toBe('1.2.4');
    expect(run).not.toHaveBeenCalled();
    await expect(latestPublishedVersion('bot', async () => undefined, run)).resolves.toBe('1.2.3');
    expect(run.mock.calls[0]?.[1]).toEqual(expect.arrayContaining(['view', 'bot@latest', 'version']));
  });

  it('reports nothing when npm cannot tell either', async () => {
    const run = vi.fn().mockResolvedValue({ code: 1, stdout: '', stderr: 'ECONNRESET' });
    await expect(latestPublishedVersion('bot', async () => undefined, run)).resolves.toBeUndefined();
  });
});
