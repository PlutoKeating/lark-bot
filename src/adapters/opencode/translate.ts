import type { AgentEvent, UserQuestion, UserQuestionAnswer } from '../types.js';
import type { OpenCodeEvent } from './client.js';

type Content = { type: 'text'; text: string } | { type: 'file'; uri: string; name?: string | null };

function outputText(content: readonly Content[] | undefined): string {
  return (content ?? []).map((part) => part.type === 'text' ? part.text : part.name ?? part.uri).join('\n');
}

/** Turns the events of one session into bridge events. */
export class EventTranslator {
  private readonly toolNames = new Map<string, string>();
  /** Tools the model started to write but that did not run yet. */
  private readonly unstarted = new Set<string>();

  translate({ type, data }: OpenCodeEvent): AgentEvent[] {
    const id = String(data.id);
    switch (type) {
      case 'session.text.delta':
        return [{ type: 'text', delta: String(data.delta) }];
      case 'session.text.ended':
        return [{ type: 'text_end' }];
      case 'session.reasoning.delta':
        return [{ type: 'thinking', delta: String(data.delta) }];
      case 'session.tool.input.started':
        this.toolNames.set(id, String(data.name));
        this.unstarted.add(id);
        return [{ type: 'tool_use', id, name: String(data.name), input: undefined }];
      case 'session.tool.called':
        this.unstarted.delete(id);
        return [{ type: 'tool_use', id, name: this.toolNames.get(id) ?? 'tool', input: data.input }];
      case 'session.tool.success':
        return [{ type: 'tool_result', id, output: outputText(data.content as Content[]), isError: false }];
      case 'session.tool.failed':
        this.unstarted.delete(id);
        return [{ type: 'tool_result', id, output: (data.error as { message: string }).message, isError: true }];
      case 'session.tool.progress':
        return [{ type: 'activity' }];
      case 'session.retry.scheduled': {
        const toolIds = [...this.unstarted];
        this.unstarted.clear();
        return [{ type: 'attempt_discarded', toolIds }, { type: 'notice', notice: 'model-retry' }];
      }
      case 'session.step.ended': {
        const tokens = data.tokens as { input: number; output: number; cache: { read: number; write: number } };
        return [
          {
            type: 'usage',
            inputTokens: tokens.input,
            outputTokens: tokens.output,
            cacheReadTokens: tokens.cache.read,
            cacheWriteTokens: tokens.cache.write,
          },
          ...(data.finish === 'length' ? [{ type: 'notice', notice: 'max-tokens' } as const] : []),
        ];
      }
      default:
        return [];
    }
  }
}

interface FormOption {
  value: string;
  label: string;
  description?: string;
}

export interface FormField {
  key: string;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'multiselect' | 'external';
  title?: string;
  description?: string;
  hidden?: boolean;
  options?: FormOption[];
  url?: string;
}

export interface Form {
  id: string;
  sessionID: string;
  title: string;
  fields: FormField[];
}

const BOOLEAN_OPTIONS: FormOption[] = [{ value: 'true', label: '是 / Yes' }, { value: 'false', label: '否 / No' }];

function optionsOf(field: FormField): FormOption[] {
  return field.type === 'boolean' ? BOOLEAN_OPTIONS : field.options ?? [];
}

export function formQuestions(form: Form): UserQuestion[] {
  return form.fields.filter((field) => field.hidden !== true).map((field) => ({
    id: field.key,
    question: [
      field.title ?? form.title,
      field.description,
      field.url,
      field.type === 'number' || field.type === 'integer' ? '（填数字 / Enter a number）' : undefined,
    ].filter(Boolean).join('\n'),
    multiSelect: field.type === 'multiselect',
    options: optionsOf(field).map(({ label, description }) => ({ label, ...(description ? { description } : {}) })),
  }));
}

type FormValue = string | number | boolean | string[];

export function formAnswer(form: Form, answers: readonly UserQuestionAnswer[]): Record<string, FormValue> {
  return Object.fromEntries(answers.flatMap((answer): Array<[string, FormValue]> => {
    const field = form.fields.find(({ key }) => key === answer.id);
    if (field === undefined || field.type === 'external') return [];
    const options = optionsOf(field);
    const values = [
      ...answer.selected.map((label) => options.find((option) => option.label === label)?.value ?? label),
      ...(answer.custom === undefined ? [] : [answer.custom]),
    ];
    if (field.type === 'multiselect') return [[answer.id, values]];
    const value = values[0];
    if (value === undefined) return [];
    if (field.type === 'boolean') return [[answer.id, value === 'true']];
    return [[answer.id, field.type === 'string' ? value : Number(value)]];
  }));
}
