import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SessionStore } from '../../src/session/store.js';

describe('SessionStore', () => {
  it('resolves a live session id back to its scope', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-session-'));
    try {
      const store = new SessionStore(join(root, 'sessions.json'));
      store.set('chat-a', 'opencode', 'session-1', '/tmp/project-a');
      store.set('chat-b', 'opencode', 'session-2', '/tmp/project-b');
      expect(store.scopeForSession('session-1')).toBe('chat-a');
      expect(store.scopeForSession('session-2')).toBe('chat-b');
      expect(store.scopeForSession('session-3')).toBeUndefined();
      // set() schedules an asynchronous persist; flush it before the temp dir
      // is removed so writeFileAtomic's temp file cannot race with rmdir
      // (ENOTEMPTY flake under load).
      await store.flush();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('persists and restores session bindings', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-session-'));
    const path = join(root, 'sessions.json');

    try {
      const store = new SessionStore(path);
      store.set('chat-a', 'opencode', 'session-1', '/tmp/project-a');
      store.recordExchange('chat-a', '/tmp/project-a', ['hello'], 'hi there');
      await store.flush();

      const reloaded = new SessionStore(path);
      await reloaded.load();

      expect(reloaded.resumeFor('chat-a', '/tmp/project-a', 'opencode')).toBe('session-1');
      expect(reloaded.resumeFor('chat-a', '/tmp/other', 'opencode')).toBeUndefined();
      expect(reloaded.historyFor('chat-a', '/tmp/project-a')).toEqual([
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi there' },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('clears the native session binding while keeping the transcript', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-session-'));
    const path = join(root, 'sessions.json');

    try {
      const store = new SessionStore(path);
      store.set('chat-a', 'opencode', 'session-1', '/tmp/project-a');
      store.recordExchange('chat-a', '/tmp/project-a', ['hello'], 'hi there');
      await store.flush();

      store.clearSession('chat-a', '/tmp/project-a');
      await store.flush();

      expect(store.resumeFor('chat-a', '/tmp/project-a', 'opencode')).toBeUndefined();
      expect(store.historyFor('chat-a', '/tmp/project-a')).toEqual([
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi there' },
      ]);

      const reloaded = new SessionStore(path);
      await reloaded.load();
      expect(reloaded.resumeFor('chat-a', '/tmp/project-a', 'opencode')).toBeUndefined();
      expect(reloaded.historyFor('chat-a', '/tmp/project-a')).toHaveLength(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('persists cumulative token metrics and clears them with the session', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-session-'));
    const path = join(root, 'sessions.json');

    try {
      const store = new SessionStore(path);
      store.set('chat-a', 'opencode', 'session-1', '/tmp/project-a');
      store.recordUsage('chat-a', '/tmp/project-a', {
        inputTokens: 10,
        outputTokens: 4,
        cacheReadTokens: 20,
      });
      store.recordUsage('chat-a', '/tmp/project-a', {
        inputTokens: 3,
        outputTokens: 2,
        cacheWriteTokens: 5,
      });
      store.recordContextUsage('chat-a', '/tmp/project-a', {
        usedTokens: 32,
        contextWindow: 128,
        sessionId: 'session-1',
        model: 'gateway/model-a',
      });
      store.recordContextUsage('chat-a', '/tmp/project-a', {
        usedTokens: 64,
        contextWindow: 256,
        sessionId: 'session-2',
        model: 'gateway/model-b',
      });
      await store.flush();

      const reloaded = new SessionStore(path);
      await reloaded.load();
      expect(reloaded.metricsFor('chat-a', '/tmp/project-a', {
        sessionId: 'session-1',
        model: 'gateway/model-a',
      })).toEqual({
        inputTokens: 13,
        outputTokens: 6,
        cacheReadTokens: 20,
        cacheWriteTokens: 5,
        contextUsedTokens: 32,
        contextWindow: 128,
      });
      expect(reloaded.metricsFor('chat-a', '/tmp/project-a', {
        sessionId: 'session-2',
        model: 'gateway/model-b',
      })).toEqual({
        inputTokens: 13,
        outputTokens: 6,
        cacheReadTokens: 20,
        cacheWriteTokens: 5,
        contextUsedTokens: 64,
        contextWindow: 256,
      });
      expect(reloaded.metricsFor('chat-a', '/tmp/project-a', {
        sessionId: 'session-3',
        model: 'gateway/model-c',
      })).toEqual({
        inputTokens: 13,
        outputTokens: 6,
        cacheReadTokens: 20,
        cacheWriteTokens: 5,
      });

      expect(reloaded.clear('chat-a', '/tmp/project-a')).toBe(true);
      expect(reloaded.metricsFor('chat-a', '/tmp/project-a')).toBeUndefined();
      await reloaded.flush();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('archives overflow beyond the retention window', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-session-'));
    const path = join(root, 'sessions.json');
    const archived: unknown[] = [];

    try {
      const store = new SessionStore(path);
      store.recordExchange('chat-a', '/tmp/project', ['one'], 'r1', {
        retention: 2,
        onArchive: (overflow) => {
          archived.push(overflow);
        },
      });
      store.recordExchange('chat-a', '/tmp/project', ['two'], 'r2', {
        retention: 2,
        onArchive: (overflow) => {
          archived.push(overflow);
        },
      });
      await store.flush();

      expect(archived).toEqual([
        [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'r1' }],
      ]);
      expect(store.historyFor('chat-a', '/tmp/project')).toEqual([
        { role: 'user', content: 'two' },
        { role: 'assistant', content: 'r2' },
      ]);
      expect(store.historyFor('chat-a', '/tmp/project')).toHaveLength(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps independent sessions and metrics when one scope switches workspaces', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-session-workspaces-'));
    const path = join(root, 'sessions.json');
    try {
      const store = new SessionStore(path);
      store.set('chat-a', 'opencode', 'session-a', '/tmp/project-a');
      store.recordExchange('chat-a', '/tmp/project-a', ['question a'], 'answer a');
      store.recordUsage('chat-a', '/tmp/project-a', { inputTokens: 10 });
      store.set('chat-a', 'opencode', 'session-b', '/tmp/project-b');
      store.recordExchange('chat-a', '/tmp/project-b', ['question b'], 'answer b');
      store.recordUsage('chat-a', '/tmp/project-b', { inputTokens: 20 });
      await store.flush();

      const reloaded = new SessionStore(path);
      await reloaded.load();
      expect(reloaded.resumeFor('chat-a', '/tmp/project-a', 'opencode')).toBe('session-a');
      expect(reloaded.resumeFor('chat-a', '/tmp/project-b', 'opencode')).toBe('session-b');
      expect(reloaded.historyFor('chat-a', '/tmp/project-a')[0]?.content).toBe('question a');
      expect(reloaded.historyFor('chat-a', '/tmp/project-b')[0]?.content).toBe('question b');
      expect(reloaded.metricsFor('chat-a', '/tmp/project-a')).toEqual({ inputTokens: 10 });
      expect(reloaded.metricsFor('chat-a', '/tmp/project-b')).toEqual({ inputTokens: 20 });

      expect(reloaded.clear('chat-a', '/tmp/project-b')).toBe(true);
      expect(reloaded.resumeFor('chat-a', '/tmp/project-a', 'opencode')).toBe('session-a');
      expect(reloaded.resumeFor('chat-a', '/tmp/project-b', 'opencode')).toBeUndefined();
      await reloaded.flush();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('starts a new session with another agent and keeps the transcript', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lark-bot-session-agent-'));
    const path = join(root, 'sessions.json');
    try {
      const first = new SessionStore(path);
      first.set('chat-a', 'opencode', 'session-1', '/tmp/a');
      first.recordExchange('chat-a', '/tmp/a', ['question'], 'answer');
      await first.flush();

      const second = new SessionStore(path);
      await second.load();
      expect(second.resumeFor('chat-a', '/tmp/a', 'other')).toBeUndefined();
      expect(second.historyFor('chat-a', '/tmp/a')).toHaveLength(2);
      second.set('chat-a', 'other', 'session-2', '/tmp/a');
      expect(second.resumeFor('chat-a', '/tmp/a', 'other')).toBe('session-2');
      await second.flush();

      const back = new SessionStore(path);
      await back.load();
      expect(back.resumeFor('chat-a', '/tmp/a', 'opencode')).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps an interrupted request without trimming the transcript or repeating a recorded one', () => {
    const store = new SessionStore(':memory:');
    for (let index = 0; index < 60; index += 1) store.recordExchange('c', '/w', [`q${index}`], `a${index}`, { retention: 0 });
    store.recordUnanswered('c', '/w', 'q59');
    expect(store.historyFor('c', '/w')).toHaveLength(120);
    store.recordUnanswered('c', '/w', '被打断的事');
    expect(store.historyFor('c', '/w')).toHaveLength(121);
    expect(store.historyFor('c', '/w').at(-1)).toEqual({ role: 'user', content: '被打断的事' });
  });
});
