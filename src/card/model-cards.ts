import { randomUUID } from 'node:crypto';
import type { AgentModelRoute, AgentProvider } from '../adapters/types.js';
import { routeText } from '../agents/models.js';
import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, form, header, input as textInput, md, select } from './kit.js';
import type { LocalizedText } from './settled-card.js';

export interface ModelCardInput {
  providers: readonly AgentProvider[];
  /** The model in use; undefined when it cannot be used, or when the agent decides. */
  current: AgentModelRoute | undefined;
  /** How the model in use is called, also when it cannot be used. */
  currentName: string | undefined;
  /** What applies where nothing was chosen, as `provider/model`. */
  defaultModel: string | undefined;
  /** Whether keys can be given to the agent from the chat. */
  canConnect: boolean;
}

export interface ModelOption {
  label: string;
  value: string;
}

/**
 * The Feishu SDK drops a repeated identical action on one message, comparing
 * the first 128 characters. Cards here are replaced in place, so every version
 * needs values of its own.
 */
function cardVersion(): string {
  return randomUUID().slice(0, 8);
}

/** More options than this scroll off a phone screen as buttons. */
const MAX_OPTION_BUTTONS = 6;

/**
 * Feishu refuses a card above 30 KB, and every option is in it twice, once per
 * language. The model in use and its provider come first.
 */
export const MAX_LISTED_MODELS = 60;

export function modelOptions(providers: readonly AgentProvider[]): ModelOption[] {
  return providers.flatMap(({ id: provider, name, models }) =>
    models.map((model) => ({ label: `${model.name} · ${name}`, value: routeText({ provider, model: model.id }) })));
}

/** Pick a model with one tap. */
export function renderModelCard(input: ModelCardInput): object {
  const version = cardVersion();
  const { current } = input;
  const currentModel = current && routeText(current);
  const all = [...input.providers]
    .sort((a, b) => Number(b.id === current?.provider) - Number(a.id === current?.provider))
    .flatMap((provider) => provider.models.map((model) => ({
      provider: provider.name, name: model.name, route: routeText({ provider: provider.id, model: model.id }),
    })));
  const inUse = ({ route }: (typeof all)[number]) => route === currentModel;
  const models = [...all.filter(inUse), ...all.filter((model) => !inUse(model))].slice(0, MAX_LISTED_MODELS);

  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    const title = zh ? '切换模型' : 'Switch model';
    const action = (name: string) => ({ cmd: 'cfg', version, action: name });
    const connect = input.canConnect
      ? [button(zh ? '添加服务商' : 'Add a provider', { cmd: 'provider', version, action: 'open' }, models.length === 0 ? { type: 'primary' } : {})]
      : [];
    return {
      summary: title,
      header: header(title, 'blue', input.currentName),
      body: models.length === 0
        ? body(
            md(input.canConnect
              ? zh ? '还没有可用的模型，先添加一个服务商' : 'No model is available yet; add a provider first'
              : zh ? '⚠️ 还没有可用的模型，请先在电脑上登录 agent' : '⚠️ No model is available yet; sign in to the agent on the computer first'),
            ...connect,
          )
        : body(
            ...(currentModel === undefined && input.currentName !== undefined
              ? [md(zh ? '⚠️ 当前模型用不了，请换一个' : '⚠️ The current model cannot be used; pick another')]
              : []),
            select({
              placeholder: zh ? '选择模型' : 'Choose a model',
              ...(currentModel === undefined ? {} : { current: currentModel }),
              value: action('model-use-direct'),
              options: models.map(({ provider, name, route }) => [route, [
                name,
                ...(models.filter((model) => model.name === name).length > 1 ? [provider] : []),
                ...(route === input.defaultModel ? [zh ? '默认' : 'default'] : []),
              ].join(' · ')] as const),
            }),
            ...(all.length > models.length
              ? [button(zh ? `查找模型（共 ${String(all.length)} 个）` : `Find a model (${String(all.length)})`, action('model-find'))]
              : []),
            button(zh ? '用默认模型' : 'Use the default', action('model-reset')),
            button(zh ? '设默认模型' : 'Set the default model', action('model-default')),
            ...connect,
          ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

interface WizardStep {
  flow: string;
  step: number;
  /** Why the previous answer was refused. */
  problem?: LocalizedText;
}

/** Every step looks the same: the question on top, cancel at the bottom. */
function renderStep(
  frame: WizardStep,
  question: LocalizedText,
  controls: (zh: boolean, value: (extra: Record<string, unknown>) => object) => object[],
): object {
  const version = cardVersion();
  const value = (extra: Record<string, unknown>) =>
    ({ cmd: 'wizard', flow: frame.flow, step: frame.step, version, ...extra });
  const variant = (locale: CardLocale) => {
    const zh = locale === 'zh_cn';
    const say = (text: LocalizedText): string => zh ? text.zh : text.en;
    return {
      summary: say(question),
      header: header(say(question), 'blue'),
      body: body(
        ...(frame.problem ? [md(`⚠️ ${say(frame.problem)}`)] : []),
        ...controls(zh, value),
        button(zh ? '取消' : 'Cancel', value({ cancel: true }), { type: 'text' }),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}

export function renderModelChoiceCard(frame: WizardStep, options: readonly ModelOption[]): object {
  return renderStep(frame, { zh: '选择模型', en: 'Choose a model' }, (zh, value) =>
    options.length <= MAX_OPTION_BUTTONS
      ? options.map((option) => button(option.label, value({ choose: option.value })))
      : [select({
          placeholder: zh ? '请选择' : 'Choose',
          value: value({ select: true }),
          options: options.map((option) => [option.value, option.label] as const),
        })]);
}

/** Schema 2.0 returns input values only when the input lives inside a form. */
export function renderModelSearchCard(frame: WizardStep): object {
  return renderStep(frame, { zh: '模型名称里的几个字母', en: 'A few letters of the model name' }, (zh, value) => [form(
    `form-${frame.flow}-${String(frame.step)}`,
    textInput('answer', 'flash', { required: true }),
    button(zh ? '下一步' : 'Next', value({ submit: true }), {
      type: 'primary', submitAs: `btn-submit-${frame.flow}-${String(frame.step)}`,
    }),
  )]);
}
