import { renderManualCommandIndex } from '../commands/catalog.js';

/** How to operate and configure the channel itself. An agent reads it when a task is about that. */
export function renderAgentManual(): string {
  return `# HailIt

HailIt connects the coding agents installed on this computer with Feishu/Lark. It forwards messages, steps and questions; how an agent works, its accounts, models and permissions are set up in the agent itself.

\`lark_settings\` shows every setting of this conversation and the global defaults. \`lark_configure\` runs any command below. The permission setting of the conversation decides whether the user approves a card first (\`ask\`: every change; \`allow\`: only permissions, access, the App Secret and notification channels; \`bypass\`: never; \`deny\`: refused). Model, role, permission and timeout changes apply to the current turn; \`/new\` runs when it ends.

Permissions: with \`ask\` the agent works by its own configuration and what it asks for appears as a card. \`allow\` answers yes and \`deny\` answers no to what it asks; \`bypass\` lifts its sandbox too.

Models: \`/model\` shows what this agent offers, switches this conversation, and sets the default. Some commands are for administrators only.

The only secret of HailIt is the App Secret of the bot: \`/secret set\` opens a form for an administrator, and its value never reaches a model, transcript, log or diagnostic bundle.

While the bot is down the guardian answers in safe mode, where these settings are unavailable.

## Command index (generated from the same registry as /help)

${renderManualCommandIndex()}

## Operational surfaces

- Installation and lifecycle: \`setup\`, \`upgrade\`, \`doctor\`, \`service install|start|status|logs|restart|stop|uninstall\`, and \`guardian install|status|logs|restart|stop|uninstall\`.
- Models: chosen per conversation or as the default of the bot; the settings of the agent stay as they are.
- Agents: \`/agent\` shows which agent works here and switches it.
- Projects: every project directory has one Feishu group. \`/open <name or path>\` answers with the way into the group. Conversations never change directory. \`lark_start_task\` starts a separate piece of work, also in another project.
- Sessions: /new, /resume, /retention, /archive, /timeout, /concurrency, /stop.
- Policy/collaboration: /permission, /isolation, /role, /invite, /notify, /notifications, /replies.
`;
}
