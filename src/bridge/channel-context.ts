import type { LanguagePolicy } from '../bot/language-policy-store.js';

export interface ChannelContext {
  chatType: 'p2p' | 'group' | 'topic';
  scope: string;
  language: LanguagePolicy;
}

/** What may differ from turn to turn; the rest reaches the agent once, with the bridge's tools. */
export function renderChannelContext({ chatType, scope, language }: ChannelContext): string {
  return [
    '[Channel context — trusted bridge metadata]',
    `chat_type: ${chatType}`,
    `scope: ${scope}`,
    language.agent === 'zh'
      ? 'Write the final answer in Chinese unless the user explicitly requests another language.'
      : language.agent === 'en'
        ? 'Write the final answer in English unless the user explicitly requests another language.'
        : 'Mirror the user’s current language for the final answer unless they explicitly request another language.',
    'The user can send slash commands such as /help; the bridge handles those before you see them. lark_configure runs the same commands for you.',
  ].join('\n');
}
