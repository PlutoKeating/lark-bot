import type { MentionTarget } from '../bridge/types.js';
import type { QuestionKind } from '../card/question-card.js';
import { renderAgentManual } from './agent-manual.js';
import type { AskPayload, AskResult } from './ask-handler.js';
import type { ConfigurePayload, ConfigureResult } from './configure-handler.js';
import type { FilePayload, FileResult } from './file-handler.js';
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
        'Send a Feishu/Lark message to the current chat or to another chat or thread the bot knows.',
      inputSchema: schema(['text'], {
        text: text('The message to send.'),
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
      description: 'Ask the user a question on a Feishu/Lark card and wait for the answer. The card names the project by itself.',
      inputSchema: schema(['question'], {
        question: text('The question.'),
        background: text('Shown above the question.'),
        task: text('What the question belongs to, in one line. Without it the card quotes the request of the user.'),
        kind: { ...text('single = one choice, multi = several choices, text = free text. Defaults to single when options are given, otherwise text.'), enum: ['single', 'multi', 'text'] },
        options: list('Choices for single and multi.'),
      }),
      run: async (args, { sessionId, signal }) => {
        const { ok, answer, error } = await handlers.ask({
          sessionId,
          question: args.question as string,
          ...(args.background === undefined ? {} : { background: args.background as string }),
          ...(args.task === undefined ? {} : { task: args.task as string }),
          ...(args.kind === undefined ? {} : { kind: args.kind as QuestionKind }),
          ...(args.options === undefined ? {} : { options: args.options as string[] }),
        }, signal);
        return ok ? { ok, text: `User answered: ${JSON.stringify(answer ?? null)}` } : failed(error);
      },
    },
    {
      name: 'send_file',
      description:
        'Upload a local result file from the current workspace to the current Feishu/Lark chat. Missing, oversized, non-regular, or out-of-workspace files are refused.',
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
        'The manual of HailIt, the program that connects you with this Feishu/Lark chat: its commands, settings, installation, updates and diagnostics.',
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
        'Change the settings of the Feishu/Lark channel you are working in, for this conversation or globally: model, permissions, role, timeouts, notifications and everything else a slash command can set. Changes take effect at once, in this turn where possible. Depending on the permission setting the user first approves one card for the whole call.',
      inputSchema: schema(['commands', 'description'], {
        commands: { ...list('Command lines run in order, e.g. ["/model use provider/model", "/role reviewer"]. Add "global" to /permission for the global default; use "/model default <id>" for the default model.'), minItems: 1 },
        description: text('What the change is for. The approval card shows it.'),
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
        'Hand a separate piece of work to a new agent session in its own thread of the project’s Feishu/Lark group. The new session knows nothing of this conversation and reports in its own thread, not here. All sessions of a project share its directory.',
      inputSchema: schema(['title', 'request'], {
        title: text('The task in a few words. It heads the thread.'),
        request: text('The complete task; the new session sees nothing else.'),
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
