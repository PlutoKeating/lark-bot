import type { AcpElicitationRequest, AcpElicitationResponse } from 'acpx/runtime';
import type { UserQuestion, UserQuestionAnswer } from '../types.js';

type Value = string | number | boolean | string[];
type Option = { const?: unknown; title?: unknown; description?: unknown };

interface Field {
  type?: string;
  title?: string;
  description?: string;
  enum?: unknown[];
  oneOf?: Option[];
  items?: { enum?: unknown[]; anyOf?: Option[]; oneOf?: Option[] };
  _meta?: { codex?: { role?: string; questionId?: string } };
}

/** One field of a form an agent wants filled in, as a question for a person. */
interface Asked {
  question: UserQuestion;
  /** The value behind each label. */
  values: ReadonlyMap<string, unknown>;
  type: string | undefined;
  /** Where an answer of one's own goes; without one it takes the place of a choice. */
  note: string | undefined;
}

/** Codex offers this next to its note field, which the bot shows as the answer in one's own words. */
const OTHER = 'None of the above';

/**
 * Agents ask over ACP with a form. Claude Code and Codex both put a field for an answer in one's own words next to
 * a choice, which is part of every question here, so the two become one question.
 */
export class AskedForm {
  private readonly asked: Asked[];

  private constructor(asked: Asked[]) {
    this.asked = asked;
  }

  /** Undefined for anything but a form, such as a page to open. */
  static of(request: AcpElicitationRequest): AskedForm | undefined {
    const { mode, message, requestedSchema } = request as { mode?: string; message: string; requestedSchema?: { properties?: Record<string, Field> } };
    if (mode !== 'form' || !requestedSchema?.properties) return undefined;
    const fields = requestedSchema.properties;
    const noteOf = (id: string): string | undefined => Object.keys(fields).find((key) =>
      key === `${id}_custom` || (fields[key]!._meta?.codex?.role === 'user_note' && fields[key]!._meta?.codex?.questionId === id));
    const notes = new Set(Object.keys(fields).map(noteOf));
    const questions = Object.entries(fields).filter(([id]) => !notes.has(id));
    return new AskedForm(questions.map(([id, field]) => {
      const note = noteOf(id);
      const options = optionsOf(field).filter(({ label }) => note === undefined || label !== OTHER);
      const words = field._meta?.codex ? field.title : field.description ?? (questions.length === 1 ? message : field.title);
      return {
        question: {
          id, question: words ?? message, multiSelect: field.type === 'array',
          options: options.map(({ label, description }) => ({ label, ...(description ? { description } : {}) })),
        },
        values: new Map(options.map(({ label, value }) => [label, value])),
        type: field.type,
        note,
      };
    }));
  }

  get questions(): UserQuestion[] {
    return this.asked.map(({ question }) => question);
  }

  filledIn(answers: readonly UserQuestionAnswer[]): AcpElicitationResponse {
    const content: Record<string, Value> = {};
    for (const { question: { id, multiSelect }, values, type, note } of this.asked) {
      const answer = answers.find((candidate) => candidate.id === id);
      if (answer === undefined) continue;
      const chosen = answer.selected.map((label) => values.get(label) ?? label) as string[];
      if (answer.custom !== undefined) {
        if (note !== undefined) content[note] = answer.custom;
        else chosen.push(answer.custom);
      }
      if (chosen.length === 0) continue;
      content[id] = multiSelect ? chosen : type === 'number' || type === 'integer' ? Number(chosen[0]) : chosen[0]!;
    }
    return { action: 'accept', content };
  }
}

function optionsOf(field: Field): Array<{ label: string; value: unknown; description?: string }> {
  const titled = field.oneOf ?? field.items?.anyOf ?? field.items?.oneOf;
  if (titled) {
    return titled.map((option) => ({
      label: String(option.title ?? option.const), value: option.const, ...(option.description ? { description: String(option.description) } : {}),
    }));
  }
  if (field.type === 'boolean') return [{ label: 'Yes', value: true }, { label: 'No', value: false }];
  return (field.enum ?? field.items?.enum ?? []).map((value) => ({ label: String(value), value }));
}

