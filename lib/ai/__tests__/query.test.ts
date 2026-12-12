import { describe, expect, it } from 'vitest';
import { isFillInQuestion, retrievalQuery } from '@/lib/ai/query';

describe('retrievalQuery', () => {
  it('drops fill-in instructions and blanks', () => {
    expect(retrievalQuery('اكمل عين المهدي ...... رئيسا للامناء بعد تحرير الخرطوم')).toBe(
      'عين المهدي رئيسا للامناء بعد تحرير الخرطوم'
    );
    expect(retrievalQuery('أكمل الفراغ بالكلمة المناسبة: وقعت اتفاقية مياه النيل عام …')).toBe(
      'وقعت اتفاقية مياه النيل عام'
    );
    expect(retrievalQuery('٢. أكمل ما يلي: أول حاكم عام هو ____')).toBe('أول حاكم عام هو');
    expect(retrievalQuery('قضى السلاجقة على البيزنطيين في موقعة ( ) عام ١٠٧١م')).toBe(
      'قضى السلاجقة على البيزنطيين في موقعة عام ١٠٧١م'
    );
  });

  it('leaves normal questions unchanged', () => {
    expect(retrievalQuery('ما أسباب قيام الثورة المهدية؟')).toBe('ما أسباب قيام الثورة المهدية؟');
    expect(retrievalQuery('ما هي القيم الكاملة للمهدية؟')).toBe('ما هي القيم الكاملة للمهدية؟');
  });

  it('falls back to the original when nothing meaningful is left', () => {
    expect(retrievalQuery('أكمل ......')).toBe('أكمل ......');
  });

  it('detects fill-in items', () => {
    expect(isFillInQuestion('اكمل: أول صحيفة سودانية هي ....')).toBe(true);
    expect(isFillInQuestion('من هو عثمان دقنة؟')).toBe(false);
  });
});
