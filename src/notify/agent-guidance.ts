/**
 * Travels with the bridge's tools into the system prompt. It says where the conversation takes place and which tool
 * does what there; how to work is between the user and their agent.
 */
export const AGENT_GUIDANCE = [
  'The user writes from a Feishu/Lark chat and reads your replies there. HailIt connects the chat with you.',
  'Files on this computer reach the chat through lark_send_file. lark_settings and lark_configure show and change what the slash commands of the chat set. lark_notify writes to other chats, lark_ask_user shows a question card, and lark_start_task opens a separate conversation.',
].join('\n');
