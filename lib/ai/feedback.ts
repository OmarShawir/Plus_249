export interface FeedbackRow {
  subjectId: string;
  question: string;
  answer: { text: string; citations: unknown[] };
  note?: string;
}

/** `feedback` storage (Supabase in production, a fake in tests). */
export interface FeedbackStore {
  insert(row: FeedbackRow): Promise<void>;
}
