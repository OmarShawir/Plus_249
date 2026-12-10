import { describe, expect, it } from 'vitest';
import {
  buildCitations,
  isRefusalAnswer,
  parseMarkers,
  stripInvalidMarkers,
  validMarkers,
} from '@/lib/ai/citations';
import { REFUSAL_SENTENCE } from '@/lib/ai/prompts/v1';
import type { RetrievedChunk } from '@/lib/ai/types';

function chunk(id: number, extra: Partial<RetrievedChunk> = {}): RetrievedChunk {
  return {
    id,
    bookId: 'book-1',
    kind: 'text',
    content: `content ${id}`,
    similarity: 0.8,
    score: 0.03,
    ...extra,
  };
}

describe('parseMarkers', () => {
  it('reads single, grouped, comma, Arabic comma, and Arabic-Indic markers in order', () => {
    expect(parseMarkers('أ [1] ب [2][3] ج [1، 4] د [5,6] هـ [٧]')).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('ignores non-numeric brackets', () => {
    expect(parseMarkers('[صورة] و [غير واضح] و [a]')).toEqual([]);
  });
});

describe('validMarkers', () => {
  it('keeps only markers within 1..k', () => {
    expect(validMarkers('[0] [1] [3] [4] [9]', 3)).toEqual([1, 3]);
  });

  it('returns empty when there are no markers', () => {
    expect(validMarkers('إجابة بلا مراجع', 3)).toEqual([]);
  });
});

describe('stripInvalidMarkers', () => {
  it('drops out-of-range markers and keeps valid ones', () => {
    expect(stripInvalidMarkers('نص [1، 9] ثم [7] ثم [2]', 3)).toBe('نص [1] ثم  ثم [2]');
  });
});

describe('isRefusalAnswer', () => {
  it('detects the exact refusal sentence with quotes or trailing space', () => {
    expect(isRefusalAnswer(REFUSAL_SENTENCE)).toBe(true);
    expect(isRefusalAnswer(`  «${REFUSAL_SENTENCE}»  `)).toBe(true);
    expect(isRefusalAnswer('هذه المعلومة غير واردة في الكتاب المقرر')).toBe(true);
  });

  it('does not treat an answer that contains the sentence plus content as a refusal', () => {
    expect(isRefusalAnswer(`${REFUSAL_SENTENCE} لكن الكتاب يذكر أن ... [1]`)).toBe(false);
  });
});

describe('buildCitations', () => {
  it('builds citations from chunks and books, preferring the printed page', () => {
    const chunks = [
      chunk(10, { printedPage: '25', pdfPageStart: 33, unit: 'الوحدة الأولى', lesson: 'الدرس 5' }),
      chunk(11, { pdfPageStart: 40 }),
    ];
    const citations = buildCitations('أ [2] ب [1] ج [5]', chunks, {
      'book-1': { title: 'كتاب التاريخ', driveId: 'drive-123' },
    });
    expect(citations).toEqual([
      { marker: 2, chunkId: 11, bookTitle: 'كتاب التاريخ', unit: undefined, lesson: undefined, page: '40', driveId: 'drive-123' },
      { marker: 1, chunkId: 10, bookTitle: 'كتاب التاريخ', unit: 'الوحدة الأولى', lesson: 'الدرس 5', page: '25', driveId: 'drive-123' },
    ]);
  });
});
