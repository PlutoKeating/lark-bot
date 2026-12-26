import { describe, expect, it, vi } from 'vitest';
import { ActiveRuns } from '../../src/bot/active-runs.js';
import { QuestionRegistry } from '../../src/bot/questions.js';
import { RunningTasks } from '../../src/bot/running-tasks.js';
import { ScopeDirectory } from '../../src/bridge/scope-directory.js';
import { buildAskHandler, type AskPayload } from '../../src/notify/ask-handler.js';
import { SessionStore } from '../../src/session/store.js';
import { channelStubs } from '../fixtures/channel.js';

const ABOUT = { task: '修好登录页', background: '两种做法都行' };

/** One conversation in a thread, whose agent runs the session `s1`. */
function conversation(sendCard = vi.fn(async (_chatId: string, _card: object, _options?: object): Promise<string> => 'om_question')) {
  const [sessions, scopeDirectory, questions] = [new SessionStore(':memory:'), new ScopeDirectory(':memory:'), new QuestionRegistry()];
  sessions.set('scope', 'test', 's1', '/tmp/shop');
  scopeDirectory.register('scope', 'oc_chat', 'omt_thread', 'topic', 'om_first');
  const ask = buildAskHandler({
    sessions, scopeDirectory, questions, tasks: new RunningTasks(new ActiveRuns(), sessions), channel: { ...channelStubs(), sendCard },
  });
  return {
    questions, sendCard,
    ask: (payload: Partial<AskPayload> & { question: string }, signal?: AbortSignal) => ask({ sessionId: 's1', ...ABOUT, ...payload }, signal),
  };
}

describe('lark_ask_user', () => {
  it('asks where the session talks, with what the person needs to decide, and hands back the answer', async () => {
    const { ask, questions, sendCard } = conversation();
    const answer = ask({ question: '用哪种？', options: ['重写', '修补'] });
    const open = await vi.waitFor(() => {
      const found = questions.pendingForMessage('om_question');
      if (!found) throw new Error('not shown yet');
      return found;
    });

    const [chatId, card, options] = sendCard.mock.calls[0]!;
    expect([chatId, options]).toEqual(['oc_chat', { threadId: 'omt_thread', replyTo: 'om_first' }]);
    const shown = JSON.stringify(card);
    for (const part of ['shop', ABOUT.task, ABOUT.background, '用哪种？', '重写', '修补', open.id]) expect(shown).toContain(part);

    questions.resolve('scope', open.id, '修补');
    expect(await answer).toEqual({ ok: true, answer: '修补' });
  });

  it('knows no answer for a session it has never seen', async () => {
    const { ask, sendCard } = conversation();
    expect(await ask({ sessionId: 'nobody', question: '?' })).toEqual({ ok: false, error: 'unknown session: nobody' });
    expect(sendCard).not.toHaveBeenCalled();
  });

  it('leaves only its own question unanswered when the card does not arrive', async () => {
    const { ask, questions } = conversation(vi.fn(async () => { throw new Error('Feishu is away'); }));
    const other = questions.register('scope', { kind: 'text', question: '别的' }, 's0');
    expect(await ask({ question: '?' })).toEqual({ ok: false, error: 'Feishu is away' });
    expect(questions.pendingCount('scope')).toBe(1);
    questions.resolve('scope', other.id, '还在');
    expect(await other.promise).toBe('还在');
  });

  it('takes the question back once the agent stopped waiting', async () => {
    const { ask, questions, sendCard } = conversation();
    const waiting = new AbortController();
    const asked = ask({ question: '?' }, waiting.signal);
    await vi.waitFor(() => expect(questions.pendingForMessage('om_question')).toBeDefined());
    waiting.abort();
    expect(await asked).toEqual({ ok: false, error: 'question cancelled' });

    sendCard.mockClear();
    expect(await ask({ question: '?' }, AbortSignal.abort())).toEqual({ ok: false, error: 'question cancelled' });
    expect(sendCard).not.toHaveBeenCalled();
    expect(questions.pendingCount('scope')).toBe(0);
  });
});
