export interface FeedbackRow {
  subjectId: string;
  question: string;
  answer: { text: string; citations: unknown[] };
  note?: string;
  /** X-Request-Id of the answer being reported, to join with usage_log. */
  requestId?: string;
}

/** `feedback` storage (Supabase in production, a fake in tests). */
export interface FeedbackStore {
  insert(row: FeedbackRow): Promise<void>;
}
