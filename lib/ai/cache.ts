import type { Citation } from '@/lib/ai/types';

export interface CachedAnswer {
  text: string;
  citations: Citation[];
}

export interface CacheKey {
  subjectId: string;
  questionNorm: string;
  promptVersion: string;
}

/** `qa_cache` storage (Supabase in production, a fake in tests). */
export interface QaCacheStore {
  /** Returns the cached answer and increments its hit counter, or null. */
  get(key: CacheKey): Promise<CachedAnswer | null>;
  put(key: CacheKey, answer: CachedAnswer, model: string): Promise<void>;
}

/** Only valid, non-refused, cited answers are cached (Phase 3, task 4). */
export function shouldCache(args: {
  enabled: boolean;
  refused: boolean;
  citationCount: number;
  text: string;
}): boolean {
  return args.enabled && !args.refused && args.citationCount > 0 && args.text.trim().length > 0;
}
