import { describe, expect, it } from 'vitest';
import { splitInline, toBlocks } from '@/lib/ai/answer-format';

describe('splitInline', () => {
  it('turns allowed markers into cite parts and drops the rest', () => {
    expect(splitInline('قامت الثورة [1][9] عام 1881م [2، 3].', new Set([1, 2]))).toEqual([
      { type: 'text', text: 'قامت الثورة ' },
      { type: 'cite', marker: 1 },
      { type: 'text', text: ' عام 1881م ' },
      { type: 'cite', marker: 2 },
      { type: 'text', text: '.' },
    ]);
  });

  it('keeps plain text unchanged and never produces HTML', () => {
    expect(splitInline('<b>نص</b>', new Set())).toEqual([{ type: 'text', text: '<b>نص</b>' }]);
  });
});

describe('toBlocks', () => {
  it('builds paragraphs and ordered/bulleted lists', () => {
    const text = 'مقدمة [1]\nتكملة\n\n1. أول\n2. ثان [2]\n- نقطة';
    const blocks = toBlocks(text, new Set([1, 2]));
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'list', 'list']);
    expect(blocks[0]).toEqual({
      type: 'paragraph',
      parts: [{ type: 'text', text: 'مقدمة ' }, { type: 'cite', marker: 1 }, { type: 'text', text: ' تكملة' }],
    });
    expect(blocks[1]).toMatchObject({ ordered: true });
    expect((blocks[1] as { items: unknown[] }).items).toHaveLength(2);
    expect(blocks[2]).toMatchObject({ ordered: false });
  });
});
