/**
 * Pure evaluation helpers (no I/O) so they can be unit tested.
 * Pages are the printed page numbers of the textbook.
 */
import { normalizeArabic } from '../lib/ai/normalize-ar';

export type QuestionType = 'definition' | 'explanation' | 'problem' | 'paraphrase' | 'out_of_scope';

export interface EvalQuestion {
  id: string;
  question: string;
  type: QuestionType;
  should_refuse: boolean;
  expected_points: string[];
  expected_pages: number[];
}

/** Expand a printed page label like "25", "25-27" into page numbers. */
export function pagesFromLabel(label: string | undefined | null): number[] {
  if (!label) return [];
  const m = label.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
  if (!m) return [];
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : start;
  if (end < start || end - start > 20) return [start];
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}

export function overlaps(a: readonly number[], b: readonly number[]): boolean {
  const set = new Set(a);
  return b.some((x) => set.has(x));
}

/** Lexical check: share of the point's 3+ char words found in the answer >= minShare. */
export function pointFoundLexically(answer: string, point: string, minShare = 0.6): boolean {
  const answerNorm = normalizeArabic(answer);
  const words = normalizeArabic(point)
    .split(/[\s،,.؟?!:؛;()«»"-]+/)
    .filter((w) => w.length >= 3);
  if (words.length === 0) return answerNorm.includes(normalizeArabic(point));
  const found = words.filter((w) => answerNorm.includes(w)).length;
  return found / words.length >= minShare;
}

export function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export interface RetrievalSnapshot {
  topSimilarity: number;
  maxKeywordCoverage: number;
  chunkCount: number;
}

/** Guard decision for a given threshold (mirrors shouldRefuseByRetrieval). */
export function guardRefuses(
  snap: RetrievalSnapshot,
  similarityThreshold: number,
  keywordCoverageThreshold: number
): boolean {
  if (snap.chunkCount === 0) return true;
  if (snap.topSimilarity >= similarityThreshold) return false;
  return snap.maxKeywordCoverage < keywordCoverageThreshold;
}

export interface SweepRow {
  threshold: number;
  correctRefusal: number; // share of out-of-scope questions refused
  falseRefusal: number; // share of in-scope questions refused
}

export function thresholdSweep(
  items: ReadonlyArray<{ shouldRefuse: boolean; snap: RetrievalSnapshot }>,
  thresholds: readonly number[],
  keywordCoverageThreshold: number
): SweepRow[] {
  const oos = items.filter((i) => i.shouldRefuse);
  const inScope = items.filter((i) => !i.shouldRefuse);
  return thresholds.map((t) => ({
    threshold: t,
    correctRefusal: oos.length
      ? oos.filter((i) => guardRefuses(i.snap, t, keywordCoverageThreshold)).length / oos.length
      : 0,
    falseRefusal: inScope.length
      ? inScope.filter((i) => guardRefuses(i.snap, t, keywordCoverageThreshold)).length / inScope.length
      : 0,
  }));
}

/**
 * Recommend the threshold that keeps false refusals within `maxFalse` and
 * maximizes correct refusals; ties go to the lower (more permissive) threshold.
 */
export function recommendThreshold(rows: readonly SweepRow[], maxFalse = 0.1): SweepRow | undefined {
  const ok = rows.filter((r) => r.falseRefusal <= maxFalse);
  const pool = ok.length ? ok : [...rows].sort((a, b) => a.falseRefusal - b.falseRefusal).slice(0, 1);
  return [...pool].sort((a, b) => b.correctRefusal - a.correctRefusal || a.threshold - b.threshold)[0];
}

/** Parse the judge's JSON reply: {"points":[true,false,...]} (tolerates code fences). */
export function parseJudgeReply(reply: string, expectedCount: number): boolean[] | undefined {
  const match = reply.match(/\{[\s\S]*\}/);
  if (!match) return undefined;
  try {
    const parsed = JSON.parse(match[0]) as { points?: unknown };
    if (!Array.isArray(parsed.points) || parsed.points.length !== expectedCount) return undefined;
    return parsed.points.map((v) => v === true);
  } catch {
    return undefined;
  }
}
