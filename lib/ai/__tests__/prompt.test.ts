import { describe, expect, it } from 'vitest';
import { REFUSAL_SENTENCE, SYSTEM_PROMPT_V1, buildUserMessage, truncateAtWord } from '@/lib/ai/prompts/v1';
import { getPrompt } from '@/lib/ai/prompts';
import type { RetrievedChunk } from '@/lib/ai/types';

describe('prompt v1', () => {
  it('embeds the exact refusal sentence in the system prompt', () => {
    expect(SYSTEM_PROMPT_V1).toContain(`«${REFUSAL_SENTENCE}»`);
  });

  it('numbers chunks 1..k in order with their heading path, then the question', () => {
    const chunks: RetrievedChunk[] = [
      { id: 7, bookId: 'b', kind: 'text', content: 'سطر أول\nسطر ثان', headingPath: 'الدرس > قسم', similarity: 0.9, score: 1 },
      { id: 3, bookId: 'b', kind: 'definition', content: 'تعريف', similarity: 0.8, score: 0.5 },
    ];
    expect(buildUserMessage('  ما الثورة؟ ', chunks)).toBe(
      'المقاطع:\n[1] (الدرس > قسم) سطر أول سطر ثان\n[2] تعريف\n\nالسؤال: ما الثورة؟'
    );
  });

  it('truncates long chunks at a word boundary', () => {
    expect(truncateAtWord('كلمة طويلة جداً هنا', 12)).toBe('كلمة طويلة …');
    expect(truncateAtWord('قصير', 12)).toBe('قصير');
  });
});

describe('prompt versions', () => {
  const longChunk = {
    chunkId: 1,
    content: 'كلمة '.repeat(700).trim(), // ~3,500 characters
  } as unknown as Parameters<typeof buildUserMessage>[1][number];

  it('keeps v1 unchanged and adds the colloquial rule in v2', () => {
    expect(SYSTEM_PROMPT_V1).not.toContain('بالعامية');
    expect(getPrompt('v2').system).toContain('بالعامية السودانية');
    expect(getPrompt('v2').system).toContain(`«${REFUSAL_SENTENCE}»`);
  });

  it('v2 sends long chunks whole while v1 truncates them', () => {
    expect(getPrompt('v1').buildUserMessage('س؟', [longChunk])).toContain('…');
    expect(getPrompt('v2').buildUserMessage('س؟', [longChunk])).not.toContain('…');
  });

  it('throws on an unknown version', () => {
    expect(() => getPrompt('v9')).toThrow(/Unknown PROMPT_VERSION/);
  });
});
