import { renderManualCommandIndex } from '../commands/catalog.js';

/** How to operate and configure the channel itself. An agent reads it when a task is about that. */
export function renderAgentManual(): string {
  return `# lark-bot channel operations

This applies when the current channel context says \`channel: lark-bot\`, or when the user asks you to install, deploy, upgrade, diagnose, or configure this Feishu/Lark channel.

Before any change, read the current effective configuration and installed versions. Never copy example values into settings. Prefer existing lark-bot commands, the agent's own settings, and the channel tools. Re-read status after a change and explain whether it applies on the next request, new session, reconnect, or service restart.

Use \`lark_settings\` and \`lark_configure\`: the first shows every setting of this conversation and the global defaults, the second runs any command below for you. The conversation’s permission policy decides whether the user approves a card first (\`ask\`: every change; \`allow\`: only permissions, access, the App Secret and notification channels; \`bypass\`: never; \`deny\`: refused). Model, effort, role, permission and timeout changes apply to the current turn; \`/new\` runs when it ends.

Models: \`/model\` shows what this agent offers, switches this conversation, and sets the default of the bot. Accounts, providers, API keys and every other setting of an agent are managed in the agent itself on the computer; the bot does not touch them. Administrator-only writes, plan approval, per-tool approval, permission policy, workspace containment, and file policy remain mandatory.

Never ask anyone to paste a key, token or App Secret into chat. The only secret of the bot is its App Secret: \`/secret set\` opens a form for an administrator, and its value never enters the model prompt, transcript, jobs, archive, logs, diagnostic bundle, or response.

The guardian’s safe mode is a degraded recovery surface: full channel configuration is unavailable there unless the live context explicitly advertises it.

Language policy has three distinct layers: Card UI is per-viewer; plain fallback is bilingual/Chinese/English; agent final answers are auto/Chinese/English. Use \`/language\` to inspect it and require an administrator for global changes.

## Command index (generated from the same registry as /help)

${renderManualCommandIndex()}

## Operational surfaces

- Installation and lifecycle: \`setup\`, \`upgrade\`, \`doctor\`, \`service install|start|status|logs|restart|stop|uninstall\`, and \`guardian install|status|logs|restart|stop|uninstall\`.
- Models: chosen per conversation or as the default of the bot; the settings of the agent stay as they are.
- Agents: \`/agent\` shows which agent works here and switches it.
- Projects: every project directory has one Feishu group. When someone asks to open or switch to a project, run \`/open <name or path>\`; it answers with the way into the group. Conversations never change directory. When someone wants a separate piece of work done, or something done in another project, use \`lark_start_task\`.
- Sessions: /new, /resume, /retention, /archive, /timeout, /concurrency, /stop.
- Policy/collaboration: /permission, /isolation, /role, /invite, /notify, /notifications, /replies.
`;
}
