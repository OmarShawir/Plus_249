import { logEvent, safeErrorMessage } from '@/lib/ai/log';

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
  /** Request correlation id (also in server logs and feedback). */
  requestId?: string;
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
    logEvent('warn', 'usage_log.insert_failed', { requestId: row.requestId, error: safeErrorMessage(err) });
  });
}
