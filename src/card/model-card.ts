import { randomUUID } from 'node:crypto';
import type { AgentModelRoute, ModelListing } from '../adapters/types.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, form, header, input as textInput, md, select } from './kit.js';

/** Whether a model is chosen for this conversation or for every one that has none of its own. */
export type ModelPurpose = 'use' | 'default';

/**
 * Feishu refuses a card above 30 KB, and every option is in it twice, once per
 * language. The model in use and its provider come first.
 */
export const MAX_LISTED_MODELS = 60;

/**
 * The Feishu SDK drops a repeated identical action on one message, comparing
 * the first 128 characters. Cards here are replaced in place, so every version
 * needs values of its own. The agent is in them because another one may work here by the time of the tap.
 */
type Action = (name: string, extra?: Record<string, unknown>) => object;

function actionsOfOneCard(agent: string): Action {
  const version = randomUUID().slice(0, 8);
  return (name, extra = {}) => ({ cmd: 'model', version, agent, action: name, ...extra });
}

interface Choice {
  provider: string;
  providerName: string;
  id: string;
  selection: string;
}

export function modelChoices({ providers }: ModelListing): Choice[] {
  return providers.flatMap(({ id: provider, displayName: providerName, models }) =>
    models.map(({ id }) => ({ provider, providerName, id, selection: `${provider}/${id}` })));
}

function modelSelect(
  choices: readonly Choice[], value: object, zh: boolean, marks: { current?: string | undefined; standard?: string | undefined } = {},
): object {
  return select({
    placeholder: zh ? '选择模型' : 'Choose a model',
    ...(marks.current === undefined ? {} : { current: marks.current }),
    value,
    options: choices.map(({ id, providerName, selection }) => [selection, [
      id,
      ...(choices.filter((choice) => choice.id === id).length > 1 ? [providerName] : []),
      ...(selection === marks.standard ? [zh ? '默认' : 'default'] : []),
    ].join(' · ')] as const),
  });
}

function bothLanguages(variant: (zh: boolean) => object): object {
  const of = (locale: CardLocale) => variant(locale === 'zh_cn') as Parameters<typeof localizedCard>[0]['zhCn'];
  return localizedCard({ zhCn: of('zh_cn'), enUs: of('en_us') });
}

export interface ModelCardInput {
  agent: { id: string; name: string };
  listing: ModelListing;
  /** What this conversation uses; undefined when the agent decides. */
  current: AgentModelRoute | undefined;
  standard: AgentModelRoute | undefined;
}

/** Pick the model of this conversation with one tap. */
export function renderModelCard({ agent, listing, ...routes }: ModelCardInput): object {
  const textOf = (route: AgentModelRoute | undefined) => route && `${route.provider}/${route.model}`;
  const [current, standard] = [textOf(routes.current), textOf(routes.standard)];
  const all = modelChoices(listing);
  const rank = ({ selection, provider }: Choice) => selection === current ? 0 : provider === routes.current?.provider ? 1 : 2;
  const choices = [...all].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_LISTED_MODELS);
  const usable = current === undefined || all.some(({ provider }) => provider === routes.current?.provider);
  const action = actionsOfOneCard(agent.id);
  return bothLanguages((zh) => {
    const title = zh ? '切换模型' : 'Switch model';
    return {
      summary: title,
      header: header(title, 'blue', current),
      body: body(
        ...(all.length === 0
          ? [md(zh ? `⚠️ ${agent.name} 现在没有能用的模型。在电脑上打开 ${agent.name} 登录或填好密钥，再回来选` : `⚠️ ${agent.name} has no model it can use. Sign in or set a key in ${agent.name} on the computer, then come back`)]
          : usable ? [] : [md(zh ? '⚠️ 当前模型用不了，请换一个' : '⚠️ The current model cannot be used; pick another')]),
        ...(all.length > 0 ? [modelSelect(choices, action('use'), zh, { current, standard })] : []),
        ...(all.length > choices.length
          ? [button(zh ? `查找模型（共 ${String(all.length)} 个）` : `Find a model (${String(all.length)})`, action('find', { purpose: 'use' }))]
          : []),
        button(zh ? '用默认模型' : 'Use the default', action('reset')),
        ...(all.length > 0 ? [button(zh ? '设默认模型' : 'Set the default model', action('find', { purpose: 'default' }))] : []),
      ),
    };
  });
}

/**
 * A list that fits on a card is shown at once; a longer one is narrowed down with a few letters first.
 * `choices` are what those letters found once somebody `searched`.
 */
export function renderModelPicker(agent: string, choices: readonly Choice[], purpose: ModelPurpose, searched = false): object {
  const action = actionsOfOneCard(agent);
  const shown = choices.slice(0, MAX_LISTED_MODELS);
  const more = choices.length > shown.length;
  return bothLanguages((zh) => {
    const title = purpose === 'default'
      ? zh ? '设默认模型' : 'Set the default model'
      : zh ? '查找模型' : 'Find a model';
    return {
      summary: title,
      header: header(title, 'blue'),
      body: body(
        ...(searched && choices.length === 0 ? [md(zh ? '⚠️ 没有匹配的模型，换几个字母试试' : '⚠️ No model matches; try other letters')] : []),
        ...(searched && more ? [md(zh
          ? `找到 ${String(choices.length)} 个，这里是前 ${String(shown.length)} 个。没有想要的，就多写几个字母再找`
          : `${String(choices.length)} models match; these are the first ${String(shown.length)}. Search again with more letters if yours is missing`)] : []),
        ...(shown.length > 0 && (searched || !more) ? [modelSelect(shown, action(purpose), zh)] : []),
        ...(shown.length === 0 || more ? [
          form(
            'form-model-search',
            textInput('letters', zh ? '模型名称里的几个字母' : 'A few letters of the model name', { required: true }),
            button(zh ? '查找' : 'Find', action('search', { purpose }), { type: 'primary', submitAs: 'submit-model-search' }),
          ),
        ] : []),
        button(zh ? '返回' : 'Back', action('show'), { type: 'text' }),
      ),
    };
  });
}
