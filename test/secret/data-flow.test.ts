import { describe, expect, it } from 'vitest';
import { renderChannelContext } from '../../src/bridge/channel-context.js';
import { renderSecretCard } from '../../src/card/secret-card.js';
import { createDiagnosticBundle } from '../../src/diagnostics/bundle.js';
import { createLogger } from '../../src/core/logger.js';
import { SecretRequestRegistry } from '../../src/secret/registry.js';
import { Writable } from 'node:stream';

describe('secret data-flow boundary', () => {
  it('keeps a unique sentinel out of every agent and durable projection fixture', async () => {
    const sentinel = 'SENTINEL_secret_85_never_project';
    const stored: string[] = [];
    const registry = new SecretRequestRegistry({ configured: () => true, set: async (value) => { stored.push(value); } });
    const request = registry.register('chat-a', 'ou_admin');
    const receipt = await registry.submit('chat-a', request.id, 'ou_admin', sentinel);
    expect(stored).toEqual([sentinel]);

    let logs = '';
    const logger = createLogger(new Writable({ write(chunk, _encoding, done) { logs += String(chunk); done(); } }));
    logger.info('secret', 'configured', { ...receipt });
    const diagnostic = createDiagnosticBundle({
      version: 'test', node: process.version, platform: 'test', profile: 'default', tenant: 'feishu', agents: ['test 1.0'],
      config: { credentialsConfigured: true, allowedUsers: 1, allowedChats: 0, admins: 1, groupNoAt: false },
      request: { scope: 'chat-a', chatMode: 'p2p', workspace: '/tmp/project', model: 'provider/model', activeRunIds: [], pending: { approvals: 0, questions: 0, plans: 0 } },
      runtimeLogs: logger.recent(), knownSecrets: [sentinel],
    });
    const projections = {
      prompt: renderChannelContext({
        channel: 'lark-bot', tenant: 'feishu', chatType: 'p2p', scope: 'chat-a', bridgeProfile: 'default', adapter: 'test',
        tools: ['lark_configure'], language: { ui: 'per-viewer', plain: 'bilingual', agent: 'auto' },
      }),
      session: [], jobs: [], archive: [], card: renderSecretCard(request), receipt, logs,
      diagnostic: diagnostic.content.toString('utf8'), response: `ok=${String(receipt.ok)}`,
    };
    expect(JSON.stringify(projections)).not.toContain(sentinel);
  });
});
