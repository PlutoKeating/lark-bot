import { randomUUID } from 'node:crypto';
import type { AgentService } from '../adapters/types.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, form, header, input as textInput, md, note, select } from './kit.js';
import type { LocalizedText } from './settled-card.js';

/** Feishu refuses a card above 30 KB; more matches than this ask for a longer name anyway. */
export const MAX_LISTED_SERVICES = 60;

type Controls = (zh: boolean, value: (action: string, extra?: Record<string, unknown>) => object) => object[];

function providerCard(title: LocalizedText, problem: LocalizedText | undefined, controls: Controls): object {
  // Feishu drops a repeated identical action on one message, so every version needs values of its own.
  const version = randomUUID().slice(0, 8);
  const value = (action: string, extra: Record<string, unknown> = {}) => ({ cmd: 'provider', version, action, ...extra });
  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    const say = (text: LocalizedText): string => zh ? text.zh : text.en;
    return {
      summary: say(title),
      header: header(say(title), 'blue'),
      body: body(
        ...(problem ? [md(`⚠️ ${say(problem)}`)] : []),
        ...controls(zh, value),
        button(zh ? '取消' : 'Cancel', value('cancel'), { type: 'text' }),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

/** Step one: which service. Connected ones are a tap away, any other is found by name. */
export function renderProviderCard(connected: readonly AgentService[], problem?: LocalizedText): object {
  return providerCard({ zh: '模型服务商', en: 'Model provider' }, problem, (zh, value) => [
    ...connected.map(({ id, name }) => button(`✅ ${name}`, value('pick', { id }))),
    form(
      'provider-find',
      textInput('answer', zh ? '服务商名称，例如 DeepSeek' : 'Name of the provider, e.g. DeepSeek', { required: true }),
      button(zh ? '下一步' : 'Next', value('find'), { type: 'primary', submitAs: 'provider-find-submit' }),
    ),
  ]);
}

export function renderProviderChoiceCard(matches: readonly AgentService[]): object {
  return providerCard({ zh: '选择服务商', en: 'Choose a provider' }, undefined, (zh, value) => [select({
    placeholder: zh ? '请选择' : 'Choose',
    value: value('pick'),
    options: matches.map(({ id, name }) => [id, `${name}${matches.filter((other) => other.name === name).length > 1 ? ` · ${id}` : ''}`] as const),
  })]);
}

/** Step two: the key. */
export function renderProviderKeyCard(service: AgentService, problem?: LocalizedText): object {
  const title = { zh: `填写 ${service.name} 的 API key`, en: `API key for ${service.name}` };
  return providerCard(title, problem, (zh, value) => [
    form(
      'provider-key',
      ...service.fields.map(({ key, title: label, placeholder }) =>
        textInput(`field_${key}`, [label, placeholder].filter(Boolean).join(' · '), { required: true })),
      textInput('key', zh ? '粘贴到这里' : 'Paste it here', { input_type: 'password', required: true }),
      button(zh ? '保存' : 'Save', value('save', { id: service.id }), { type: 'primary', submitAs: 'provider-key-submit' }),
    ),
    ...(service.connected ? [button(zh ? '移除现在的 key' : 'Remove the current key', value('remove', { id: service.id }))] : []),
    note(zh ? '只保存在运行机器人的电脑上，不会发给模型' : 'Stays on the computer that runs the bot; never sent to a model'),
  ]);
}
