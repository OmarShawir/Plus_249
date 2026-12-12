import { describe, expect, it } from 'vitest';
import { toDraft } from './feedback-to-eval';

describe('toDraft', () => {
  it('maps a report to an eval draft with review context and empty expectations', () => {
    const draft = toDraft(
      {
        at: '2026-12-11T10:00:00Z',
        subject_id: 'history',
        question: ' متى تم تحرير الخرطوم؟ ',
        note: 'التاريخ غلط',
        answer: { text: 'في ١٨٨٤م [1]', citations: [{ page: '29-31' }] },
        request_id: '3f1c2a9e-1111-2222-3333-444455556666',
        model: 'gemini-3.5-flash-lite',
        prompt_version: 'v2',
        top_similarity: 0.71,
      },
      0
    );
    expect(draft).toMatchObject({
      id: 'fb-3f1c2a9e',
      question: 'متى تم تحرير الخرطوم؟',
      should_refuse: false,
      expected_points: [],
      expected_pages: [],
      _review: { student_note: 'التاريخ غلط', cited_pages: ['29-31'], prompt_version: 'v2' },
    });
  });
});
