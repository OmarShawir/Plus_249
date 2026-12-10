import { describe, expect, it } from 'vitest';
import {
  guardRefuses,
  overlaps,
  pagesFromLabel,
  parseJudgeReply,
  percentile,
  pointFoundLexically,
  recommendThreshold,
  thresholdSweep,
} from './metrics';

describe('eval metrics', () => {
  it('expands printed page labels', () => {
    expect(pagesFromLabel('25')).toEqual([25]);
    expect(pagesFromLabel('25-27')).toEqual([25, 26, 27]);
    expect(pagesFromLabel('أ، ب')).toEqual([]);
    expect(overlaps([25, 26], [26, 40])).toBe(true);
  });

  it('finds points lexically after Arabic normalization', () => {
    expect(pointFoundLexically('قامت الثورة المهدية عام ١٨٨١م', 'قيام الثورة المهدية 1881م')).toBe(true);
    expect(pointFoundLexically('إجابة عن موضوع آخر', 'معركة شيكان ونتائجها')).toBe(false);
  });

  it('computes percentiles', () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
    expect(percentile([], 50)).toBeUndefined();
  });

  it('sweeps thresholds and recommends the best one within the false-refusal budget', () => {
    const items = [
      { shouldRefuse: true, snap: { topSimilarity: 0.4, maxKeywordCoverage: 0, chunkCount: 6 } },
      { shouldRefuse: true, snap: { topSimilarity: 0.58, maxKeywordCoverage: 0, chunkCount: 6 } },
      { shouldRefuse: false, snap: { topSimilarity: 0.62, maxKeywordCoverage: 0.3, chunkCount: 6 } },
      { shouldRefuse: false, snap: { topSimilarity: 0.5, maxKeywordCoverage: 0.8, chunkCount: 6 } },
    ];
    const rows = thresholdSweep(items, [0.5, 0.6, 0.65], 0.6);
    expect(rows).toEqual([
      { threshold: 0.5, correctRefusal: 0.5, falseRefusal: 0 },
      { threshold: 0.6, correctRefusal: 1, falseRefusal: 0 },
      { threshold: 0.65, correctRefusal: 1, falseRefusal: 0.5 },
    ]);
    expect(recommendThreshold(rows)?.threshold).toBe(0.6);
    expect(guardRefuses({ topSimilarity: 0.3, maxKeywordCoverage: 0.9, chunkCount: 3 }, 0.55, 0.6)).toBe(false);
  });

  it('parses judge replies defensively', () => {
    expect(parseJudgeReply('```json\n{"points":[true,false]}\n```', 2)).toEqual([true, false]);
    expect(parseJudgeReply('{"points":[true]}', 2)).toBeUndefined();
    expect(parseJudgeReply('not json', 1)).toBeUndefined();
  });
});
