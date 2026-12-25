import { renderManualCommandIndex } from '../commands/catalog.js';

/** How to operate and configure the channel itself. An agent reads it when a task is about that. */
export function renderAgentManual(): string {
  return `# lark-bot channel operations

This applies when the current channel context says \`channel: lark-bot\`, or when the user asks you to install, deploy, upgrade, diagnose, or configure this Feishu/Lark channel.

Before any change, read the current effective configuration and installed versions. Never copy example values into settings. Prefer existing lark-bot commands, the agent's own settings, and the channel tools. Re-read status after a change and explain whether it applies on the next request, new session, reconnect, or service restart.

Use \`lark_settings\` and \`lark_configure\`: the first shows every setting of this conversation and the global defaults, the second runs any command below for you. The conversation’s permission policy decides whether the user approves a card first (\`ask\`: every change; \`allow\`: only permissions, access, providers, credentials and notification channels; \`bypass\`: never; \`deny\`: refused). Model, effort, role, permission and timeout changes apply to the current turn; \`/new\` runs when it ends.

For provider/model/settings work: inspect with \`/config\` (the model/provider/credential card; \`/model\`, \`/provider(s)\`, \`/key\` are aliases of the same card), \`/status\`, or the settings of the agent first. Support query, add, update, remove, reset-to-default, and verification. Administrator-only writes, plan approval, per-tool approval, permission policy, workspace containment, and file policy remain mandatory.

For any API key, provider credential, token, or App Secret value, never ask the user to paste it into ordinary chat and never invent a file path or configuration key. Call \`lark_request_secret\` with only a supported target type, a validated reference name, and a short purpose. The tool result intentionally contains only configured state—not the value. The value crosses Feishu/Lark's form transport to the local bridge but must never enter the model prompt, transcript, jobs, archive, logs, diagnostic bundle, or response.

The guardian’s safe mode is a degraded recovery surface: full channel configuration and secure secret collection are unavailable there unless the live context explicitly advertises them.

Language policy has three distinct layers: Card UI is per-viewer; plain fallback is bilingual/Chinese/English; agent final answers are auto/Chinese/English. Use \`/language\` to inspect it and require an administrator for global changes.

## Command index (generated from the same registry as /help)

${renderManualCommandIndex()}

## Operational surfaces

- Installation and lifecycle: \`setup\`, \`upgrade\`, \`doctor\`, \`service install|start|status|logs|restart|stop|uninstall\`, and \`guardian install|status|logs|restart|stop|uninstall\`.
- Configuration: providers, models, default route and keys are stored where the agent itself keeps them, so a change also applies when it is used without this channel. Values of keys only through the secure form.
- Agents: \`/agent\` shows which agent works here and switches it.
- Projects: every project directory has one Feishu group. When someone asks to open or switch to a project, run \`/open <name or path>\`; it answers with the way into the group. Conversations never change directory. When someone wants a separate piece of work done, or something done in another project, use \`lark_start_task\`.
- Sessions: /new, /resume, /retention, /archive, /timeout, /concurrency, /stop.
- Policy/collaboration: /permission, /isolation, /role, /invite, /notify, /notifications, /replies.
`;
}
