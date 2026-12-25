import { describe, expect, it } from 'vitest';
import { renderChannelContext, type ChannelContext } from '../../src/bridge/channel-context.js';

const context: ChannelContext = {
  chatType: 'topic', scope: 'oc_x:thread_y',
  language: { ui: 'per-viewer', plain: 'bilingual', agent: 'zh' },
};

describe('channel context', () => {
  it('tells where the turn comes from, how to answer and how commands work', () => {
    const rendered = renderChannelContext(context);
    expect(rendered).toContain('chat_type: topic');
    expect(rendered).toContain('scope: oc_x:thread_y');
    expect(rendered).toContain('Write the final answer in Chinese');
    expect(rendered).toContain('slash commands such as /help');
    expect(renderChannelContext({ ...context, language: { ...context.language, agent: 'auto' } })).toContain('Mirror the user’s current language');
  });
});
