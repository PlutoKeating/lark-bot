import { waitOnCard } from './wait-on-card.js';
import { questionSettledText } from '../card/settled-card.js';
import { renderQuestionCard, type QuestionCardInput, type QuestionKind } from '../card/question-card.js';
import { log } from '../core/logger.js';
import type { QuestionRegistry } from '../bot/questions.js';
import type { RunningTasks } from '../bot/running-tasks.js';
import type { SessionStore } from '../session/store.js';
import type { ScopeDirectory } from '../bridge/scope-directory.js';
import type { SendOptions } from '../bridge/send-options.js';

export interface AskPayload {
  sessionId: string;
  /** The task this belongs to, in one line. */
  task?: string;
  /** What came up that makes the question necessary. */
  background?: string;
  question: string;
  kind?: QuestionKind;
  options?: string[];
}

export interface AskResult {
  ok: boolean;
  answer?: string | string[] | null;
  error?: string;
}

export type AskHandler = (payload: AskPayload, signal?: AbortSignal) => Promise<AskResult>;

export interface AskHandlerDeps {
  sessions: SessionStore;
  scopeDirectory: ScopeDirectory;
  questions: QuestionRegistry;
  tasks: Pick<RunningTasks, 'describe' | 'of'>;
  channel: {
    sendCard(chatId: string, card: object, options?: SendOptions): Promise<string | undefined>;
    updateCard(messageId: string, card: object): Promise<void>;
  };
}

/**
 * Route one `lark_ask_user` tool request to a Feishu/Lark question card and
 * wait for the human answer. The tool call identifies itself by its
 * session id, which the bridge records per scope at run start; the scope is
 * resolved to the chat/thread the card is sent to.
 */
export function buildAskHandler(deps: AskHandlerDeps): AskHandler {
  async function ask(payload: AskPayload, signal?: AbortSignal): Promise<AskResult> {
    const scope = deps.sessions.scopeForSession(payload.sessionId);
    if (!scope) {
      return { ok: false, error: `unknown session: ${payload.sessionId}` };
    }
    const destination = deps.scopeDirectory.resolve(scope);
    if (!destination) {
      return { ok: false, error: `unknown scope: ${scope}` };
    }
    const kind =
      payload.kind ?? (payload.options && payload.options.length > 0 ? 'single' : 'text');
    const input: Omit<QuestionCardInput, 'id'> = {
      kind,
      task: payload.task === undefined ? deps.tasks.of(payload.sessionId) : deps.tasks.describe(payload.sessionId, payload.task),
      ...(payload.background === undefined ? {} : { background: payload.background }),
      question: payload.question,
      ...(payload.options && payload.options.length > 0
        ? { options: payload.options }
        : {}),
    };
    const { id, promise } = deps.questions.register(scope, input, payload.sessionId);
    try {
      const answer = await waitOnCard({
        channel: deps.channel,
        place: destination,
        card: renderQuestionCard({ ...input, id, actionScope: scope }),
        decision: promise,
        withdraw: () => { deps.questions.cancel(scope, id); },
        signal,
        onShown: (shown) => { if (shown) deps.questions.bindMessage(scope, id, shown); },
        outcome: (given) => questionSettledText(payload.question, given),
      });
      return answer === undefined ? { ok: false, error: 'question cancelled' } : { ok: true, answer };
    } catch (error) {
      log.fail('ask', error, { scope });
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  return ask;
}
