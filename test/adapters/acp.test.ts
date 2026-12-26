import { describe, expect, it } from 'vitest';
import type { AcpElicitationRequest } from 'acpx/runtime';
import { AskedForm } from '../../src/adapters/acp/questions.js';

const form = (message: string, properties: object): AcpElicitationRequest =>
  ({ mode: 'form', message, requestedSchema: { type: 'object', properties } }) as unknown as AcpElicitationRequest;

describe('AskedForm', () => {
  it('asks what Claude Code asks and puts an answer in one\'s own words where it belongs', () => {
    const asked = AskedForm.of(form('Two things', {
      question_0: { type: 'string', title: 'Color', description: 'Which color?', oneOf: [{ const: 'red', title: 'Red', description: 'warm' }, { const: 'blue', title: 'Blue' }] },
      question_0_custom: { type: 'string', title: 'Other' },
      question_1: { type: 'array', title: 'Sizes', description: 'Which sizes?', items: { anyOf: [{ const: 's', title: 'Small' }, { const: 'l', title: 'Large' }] } },
      question_1_custom: { type: 'string', title: 'Other' },
    }))!;
    expect(asked.questions).toEqual([
      { id: 'question_0', question: 'Which color?', multiSelect: false, options: [{ label: 'Red', description: 'warm' }, { label: 'Blue' }] },
      { id: 'question_1', question: 'Which sizes?', multiSelect: true, options: [{ label: 'Small' }, { label: 'Large' }] },
    ]);
    expect(asked.filledIn([
      { id: 'question_0', selected: [], custom: 'green' },
      { id: 'question_1', selected: ['Small', 'Large'] },
    ])).toEqual({ action: 'accept', content: { question_0_custom: 'green', question_1: ['s', 'l'] } });
  });

  it('asks what Codex asks, without its extra choice for an answer in one\'s own words', () => {
    const asked = AskedForm.of(form('Input needed', {
      q: { type: 'string', title: 'Which one?', oneOf: [{ const: 'A', title: 'A' }, { const: 'None of the above', title: 'None of the above' }] },
      note: { type: 'string', title: 'Note', _meta: { codex: { role: 'user_note', questionId: 'q' } } },
    }))!;
    expect(asked.questions).toEqual([{ id: 'q', question: expect.any(String), multiSelect: false, options: [{ label: 'A' }] }]);
    expect(asked.filledIn([{ id: 'q', selected: [], custom: 'mine' }])).toEqual({ action: 'accept', content: { note: 'mine' } });
  });

  it('leaves a page to open alone', () => {
    expect(AskedForm.of({ mode: 'url', message: 'x', url: 'https://example.com' } as unknown as AcpElicitationRequest)).toBeUndefined();
  });
});
