import type { MentionTarget } from '../bridge/types.js';
import type { QuestionKind } from '../card/question-card.js';
import { renderAgentManual } from './agent-manual.js';
import type { AskPayload, AskResult } from './ask-handler.js';
import type { ConfigurePayload, ConfigureResult } from './configure-handler.js';
import type { FilePayload, FileResult } from './file-handler.js';
import type { PlanPayload, PlanResult } from './plan-handler.js';
import type { SecretPayload, SecretResult } from './secret-handler.js';
import type { StartTaskPayload } from './start-task-handler.js';
import type { AgentTool, ToolResult } from './tool-server.js';

export interface NotifyDestination {
  chatId: string;
  threadId: string | undefined;
}

export interface NotifyTarget {
  sessionId: string;
  scope?: string;
  chatId?: string;
}

/** The named conversation, else the one the calling session belongs to; undefined when the bridge knows neither. */
export function resolveNotifyDestination(
  { sessionId, scope, chatId }: NotifyTarget,
  directory: {
    resolve(scope: string): NotifyDestination | undefined;
    resolveChat(chatId: string): NotifyDestination | undefined;
  },
  sessions: { scopeForSession(sessionId: string): string | undefined },
): NotifyDestination | undefined {
  // Models also fill in optional arguments with an empty text.
  if (scope) return directory.resolve(scope);
  if (chatId) return directory.resolveChat(chatId);
  const own = sessions.scopeForSession(sessionId);
  return own === undefined ? undefined : directory.resolve(own);
}

export interface ToolHandlers {
  resolve(target: NotifyTarget): NotifyDestination | undefined;
  send(destination: NotifyDestination, message: { text: string; mentions?: MentionTarget[] }): Promise<void>;
  ask(payload: AskPayload, signal: AbortSignal): Promise<AskResult>;
  plan(payload: PlanPayload, signal: AbortSignal): Promise<PlanResult>;
  secret(payload: SecretPayload, signal: AbortSignal): Promise<SecretResult>;
  file(payload: FilePayload): Promise<FileResult>;
  configure(payload: ConfigurePayload, signal: AbortSignal): Promise<ConfigureResult>;
  startTask(payload: StartTaskPayload): Promise<ConfigureResult>;
}

const text = (description: string): Record<string, unknown> => ({ type: 'string', description });
const list = (description: string): Record<string, unknown> => ({ type: 'array', items: { type: 'string' }, description });
const schema = (required: string[], properties: Record<string, unknown>): Record<string, unknown> =>
  ({ type: 'object', additionalProperties: false, required, properties });

const failed = (error: string | undefined): ToolResult => ({ ok: false, text: error ?? 'unknown error' });
const settled = ({ ok, result, error }: ConfigureResult): ToolResult => ok ? { ok, text: result ?? '' } : failed(error);

/** What an agent can do in Feishu/Lark. Agents show these names with a `lark_` prefix. */
export function bridgeTools(handlers: ToolHandlers): AgentTool[] {
  return [
    {
      name: 'notify',
      description:
        'Send a Feishu/Lark message to the current chat or to another chat or thread the bot knows. Use this when a task finishes and another session, group or member should be notified.',
      inputSchema: schema(['text'], {
        text: text('The message to send. Its reader sees only this message: name the project, what was being done, the result, and what they should do, if anything.'),
        scope: text('Target conversation: a chat id (oc_...) or a thread "chatId:threadId". Omit to send to the current chat.'),
        chat_id: text('Chat id, when only that is known.'),
        mention_user_ids: list('Feishu/Lark open_ids (ou_...) of the people to @mention.'),
      }),
      run: async (args, { sessionId }) => {
        const destination = handlers.resolve({
          sessionId,
          ...(args.scope === undefined ? {} : { scope: args.scope as string }),
          ...(args.chat_id === undefined ? {} : { chatId: args.chat_id as string }),
        });
        if (destination === undefined) return failed('the bot does not know this chat; omit scope and chat_id to use the current one');
        const mentions = (args.mention_user_ids as string[] | undefined ?? []).map((userId) => ({ userId }));
        await handlers.send(destination, { text: args.text as string, ...(mentions.length > 0 ? { mentions } : {}) });
        return { ok: true, text: 'Message sent.' };
      },
    },
    {
      name: 'ask_user',
      description:
        'Ask the user a question through a Feishu/Lark card when you need a decision, confirmation, or missing information before proceeding. The tool blocks until the user answers. Use it sparingly and only for choices or facts only the user can provide; resolve everything discoverable by inspection yourself first. The user follows several projects and may read only this card, hours later, without remembering this conversation: the card has to be enough to decide.',
      inputSchema: schema(['task', 'background', 'question'], {
        task: text('What you are working on, in one short line in the user’s language, e.g. "Fix the login page that logs people out". Name the goal, not the current step. The card shows the project itself.'),
        background: text('What came up that makes this question necessary, in one to three plain sentences: what you found or did, and what hangs on the answer. Explain names and terms the user has not used.'),
        question: text('The one decision or fact you need. No "as above" or "this approach". When you recommend an option, say which and why.'),
        kind: { ...text('single = one choice, multi = several choices, text = free text. Defaults to single when options are given, otherwise text.'), enum: ['single', 'multi', 'text'] },
        options: list('Choices for single and multi. Each says what happens when it is picked, in a few words.'),
      }),
      run: async (args, { sessionId, signal }) => {
        const { ok, answer, error } = await handlers.ask({
          sessionId,
          task: args.task as string,
          background: args.background as string,
          question: args.question as string,
          ...(args.kind === undefined ? {} : { kind: args.kind as QuestionKind }),
          ...(args.options === undefined ? {} : { options: args.options as string[] }),
        }, signal);
        return ok ? { ok, text: `User answered: ${JSON.stringify(answer ?? null)}` } : failed(error);
      },
    },
    {
      name: 'request_plan_approval',
      description:
        'Before modifying files, running scripts, or taking another substantial/high-risk action, draft a complete plan and call this tool before execution. It sends the full plan as a normal Feishu/Lark message, then waits for Approve or Continue planning plus optional feedback. Do not execute until approved. If revision is requested, revise the plan and call this tool again.',
      inputSchema: schema(['task', 'summary', 'plan'], {
        task: text('What you are working on, in one short line in the user’s language, e.g. "Fix the login page that logs people out".'),
        summary: text('What will change and the main risk, in one to three plain sentences. The approval card shows only this, so someone who forgot the conversation can decide from it.'),
        plan: text('Complete readable plan in Markdown.'),
      }),
      run: async (args, { sessionId, signal }) => {
        const { ok, decision, wholeTurn, feedback, error } = await handlers.plan({
          sessionId, task: args.task as string, summary: args.summary as string, plan: args.plan as string,
        }, signal);
        if (!ok) return failed(`Plan approval failed: ${error ?? 'cancelled'}`);
        const remarks = [feedback, ...(wholeTurn ? ['This approval covers the rest of this turn.'] : [])].filter(Boolean).join(' ');
        return { ok, text: `Plan decision: ${decision!}${remarks ? `; feedback: ${remarks}` : ''}` };
      },
    },
    {
      name: 'request_secret',
      description:
        'Request an administrator to enter a supported secret in an owner-only Feishu/Lark form. Never ask for or accept secret values in chat.',
      inputSchema: schema(['target', 'reference', 'purpose'], {
        target: { ...text('credential = the key of a model provider, app-secret = the App Secret of this bot.'), enum: ['credential', 'app-secret'] },
        reference: text('For credential the reference that /key list shows for the provider; for app-secret "current".'),
        purpose: text('What the secret unlocks, why it is needed now and where to get it, in one or two sentences in the user’s language. The user may not remember this conversation.'),
      }),
      run: async (args, { sessionId, signal }) => {
        const { ok, target, reference, error } = await handlers.secret({
          sessionId, target: args.target as SecretPayload['target'], reference: args.reference as string, purpose: args.purpose as string,
        }, signal);
        return ok ? { ok, text: `Secret configured: ${target!}/${reference!}` } : failed(`Secret request failed: ${error ?? 'unknown error'}`);
      },
    },
    {
      name: 'send_file',
      description:
        'Upload a local result file from the current workspace to the current Feishu/Lark chat. Use for reports, patches, images, archives, and logs. Missing, oversized, non-regular, or out-of-workspace files are refused.',
      inputSchema: schema(['path'], {
        path: text('Absolute path of the file, or a path relative to the project directory.'),
        file_name: text('Optional plain download filename.'),
      }),
      run: async (args, { sessionId }) => {
        const { ok, fileName, size, error } = await handlers.file({
          sessionId,
          path: args.path as string,
          ...(args.file_name === undefined ? {} : { fileName: args.file_name as string }),
        });
        return ok ? { ok, text: `File sent: ${String(fileName)} (${String(size)} bytes)` } : failed(error);
      },
    },
    {
      name: 'manual',
      description:
        'How to operate and safely configure the active lark-bot Feishu/Lark channel. Read it before channel setup, upgrade, deployment, diagnostics, provider/model/credential/language configuration, or command discovery.',
      inputSchema: schema([], {}),
      run: async () => ({ ok: true, text: renderAgentManual() }),
    },
    {
      name: 'settings',
      description:
        'Read the settings of the Feishu/Lark channel you are working in: model, permissions, role, directory, timeouts, notifications and global defaults, plus the available models, roles and projects and every command lark_configure accepts.',
      inputSchema: schema([], {}),
      run: async (_args, { sessionId, signal }) => settled(await handlers.configure({ sessionId }, signal)),
    },
    {
      name: 'configure',
      description:
        'Change the settings of the Feishu/Lark channel you are working in, for this conversation or globally: model, permissions, role, timeouts, notifications and everything else a slash command can set. Use it when the user asks for such a change, or when the task clearly needs one. Changes take effect at once, in this turn where possible. Depending on the permission policy the user first approves a card; put related changes in one call. Read lark_settings first when unsure of a value. Never put a secret in a command.',
      inputSchema: schema(['commands', 'description'], {
        commands: { ...list('Command lines run in order, e.g. ["/model use provider/model", "/role reviewer"]. Add "global" to /permission for the global default; use "/model default <id>" for the default model.'), minItems: 1 },
        description: text('What changes, why now, and what the user will notice, in one or two sentences in the user’s language. The approval card shows it to someone who may not remember this conversation.'),
      }),
      run: async (args, { sessionId, signal }) => {
        const commands = args.commands as string[];
        if (commands.length === 0) return failed('commands must not be empty');
        return settled(await handlers.configure({ sessionId, commands, description: args.description as string }, signal));
      },
    },
    {
      name: 'start_task',
      description:
        'Hand a separate piece of work to a new agent session in its own thread of the project’s Feishu/Lark group. Use it only when the user asks for that: “do this separately”, “start another one and look into the login error”, or, in the private chat, “have project X do …”. The new session knows nothing of this conversation and reports in its own thread, not here. All sessions of a project share its directory; if the user wants the work isolated, say in the request to use a separate git worktree.',
      inputSchema: schema(['title', 'request'], {
        title: text('The task in a few words, in the user’s language. It heads the thread in a busy group.'),
        request: text('The complete task in the user’s language: goal, relevant facts from this conversation, constraints and when it is done.'),
        project: text('Name or absolute path of the project. Omit it for the project of this group; required in the private chat.'),
      }),
      run: async (args, { sessionId }) => settled(await handlers.startTask({
        sessionId,
        task: {
          title: args.title as string,
          request: args.request as string,
          ...(args.project === undefined ? {} : { project: args.project as string }),
        },
      })),
    },
  ];
}
