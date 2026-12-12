import { logEvent, safeErrorMessage } from '@/lib/ai/log';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { CacheKey, CachedAnswer, QaCacheStore } from '@/lib/ai/cache';
import type { FeedbackRow, FeedbackStore } from '@/lib/ai/feedback';
import type { RateLimitStore } from '@/lib/ai/rate-limit';
import type { UsageLogRow, UsageLogStore } from '@/lib/ai/usage-log';

export function createServiceClient(opts: { url: string; serviceRoleKey: string }): SupabaseClient {
  if (!opts.url) throw new Error('Supabase client requires a non-empty url');
  if (!opts.serviceRoleKey) throw new Error('Supabase client requires a non-empty serviceRoleKey');
  return createClient(opts.url, opts.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

interface RlHitRow {
  allowed: boolean;
  minute_count: number;
  day_count: number;
}

export class SupabaseRateLimitStore implements RateLimitStore {
  constructor(private readonly client: SupabaseClient) {}

  async hit(key: string, perMinute: number, perDay: number) {
    const { data, error } = await this.client.rpc('rl_hit', {
      p_key: key,
      p_per_minute: perMinute,
      p_per_day: perDay,
    });
    if (error) throw new Error(`Supabase rl_hit failed: ${error.message}`);
    const row = (Array.isArray(data) ? data[0] : data) as RlHitRow | undefined;
    if (!row) throw new Error('Supabase rl_hit returned no row');
    return {
      allowed: Boolean(row.allowed),
      minuteCount: Number(row.minute_count),
      dayCount: Number(row.day_count),
    };
  }
}

interface QaCacheRow {
  id: number;
  answer: CachedAnswer;
  hits: number;
}

export class SupabaseQaCacheStore implements QaCacheStore {
  constructor(private readonly client: SupabaseClient) {}

  async get(key: CacheKey): Promise<CachedAnswer | null> {
    const { data, error } = await this.client
      .from('qa_cache')
      .select('id, answer, hits')
      .eq('subject_id', key.subjectId)
      .eq('question_norm', key.questionNorm)
      .eq('prompt_version', key.promptVersion)
      .maybeSingle();
    if (error) throw new Error(`Supabase qa_cache read failed: ${error.message}`);
    if (!data) return null;
    const row = data as QaCacheRow;
    // Best-effort hit counter; a lost increment under concurrency is acceptable.
    void this.client
      .from('qa_cache')
      .update({ hits: row.hits + 1 })
      .eq('id', row.id)
      .then(({ error: updError }) => {
        if (updError) logEvent('warn', 'cache.hit_update_failed', { error: safeErrorMessage(updError.message) });
      });
    return row.answer;
  }

  async put(key: CacheKey, answer: CachedAnswer, model: string): Promise<void> {
    const { error } = await this.client.from('qa_cache').upsert(
      {
        subject_id: key.subjectId,
        question_norm: key.questionNorm,
        prompt_version: key.promptVersion,
        answer,
        model,
      },
      { onConflict: 'subject_id,question_norm,prompt_version', ignoreDuplicates: true }
    );
    if (error) throw new Error(`Supabase qa_cache write failed: ${error.message}`);
  }
}

export class SupabaseUsageLogStore implements UsageLogStore {
  constructor(private readonly client: SupabaseClient) {}

  async insert(row: UsageLogRow): Promise<void> {
    const { error } = await this.client.from('usage_log').insert({
      subject_id: row.subjectId,
      cache_hit: row.cacheHit,
      refused: row.refused,
      refusal_kind: row.refusalKind ?? null,
      model: row.model ?? null,
      prompt_version: row.promptVersion,
      tokens_in: row.tokensIn ?? null,
      tokens_out: row.tokensOut ?? null,
      latency_ms: row.latencyMs,
      top_similarity: row.topSimilarity ?? null,
      error_code: row.errorCode ?? null,
      // Only sent when set, so scripts work before 0007_observability.sql adds the column.
      ...(row.requestId ? { request_id: row.requestId } : {}),
    });
    if (error) throw new Error(`Supabase usage_log insert failed: ${error.message}`);
  }
}

export class SupabaseFeedbackStore implements FeedbackStore {
  constructor(private readonly client: SupabaseClient) {}

  async insert(row: FeedbackRow): Promise<void> {
    const { error } = await this.client.from('feedback').insert({
      subject_id: row.subjectId,
      question: row.question,
      answer: row.answer,
      note: row.note ?? null,
      ...(row.requestId ? { request_id: row.requestId } : {}),
    });
    if (error) throw new Error(`Supabase feedback insert failed: ${error.message}`);
  }
}
