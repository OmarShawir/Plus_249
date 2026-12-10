export type RefusalKind = 'low_similarity' | 'model_declined';

export interface UsageLogRow {
  subjectId: string;
  cacheHit: boolean;
  refused: boolean;
  refusalKind?: RefusalKind;
  model?: string;
  promptVersion: string;
  tokensIn?: number;
  tokensOut?: number;
  latencyMs: number;
  topSimilarity?: number;
  errorCode?: string;
}

/** `usage_log` storage (Supabase in production, a fake in tests). */
export interface UsageLogStore {
  insert(row: UsageLogRow): Promise<void>;
}

/**
 * Fire-and-forget: never blocks or fails the response. Errors are reported with
 * their message only (no request data, no secrets).
 */
export function logUsage(store: UsageLogStore, row: UsageLogRow): void {
  store.insert(row).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'unknown error';
    console.warn(`[murshid] usage_log insert failed: ${message}`);
  });
}
