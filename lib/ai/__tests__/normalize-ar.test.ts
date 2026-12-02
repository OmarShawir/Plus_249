import { describe, expect, it } from 'vitest';
import vectors from '@/docs/normalize-ar-tests.json';
import { normalizeArabic } from '@/lib/ai/normalize-ar';

describe('normalizeArabic', () => {
  it('contains at least 15 shared test vectors', () => {
    expect(vectors.length).toBeGreaterThanOrEqual(15);
  });

  for (const vector of vectors) {
    it(`normalizes: ${vector.name}`, () => {
      expect(normalizeArabic(vector.input)).toBe(vector.expected);
    });
  }

  it('keeps taa marbuta distinct from haa', () => {
    expect(normalizeArabic('مدرسة')).not.toBe(normalizeArabic('مدرسه'));
  });
});
