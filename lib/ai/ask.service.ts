import type { EmbeddingsAdapter } from '@/lib/ai/adapters/embeddings/types';
import type { LlmAdapter } from '@/lib/ai/adapters/llm/types';
import type { VectorStore } from '@/lib/ai/adapters/vectorstore/types';
import { shouldCache, type QaCacheStore } from '@/lib/ai/cache';
import { buildCitations, isRefusalAnswer, validMarkers } from '@/lib/ai/citations';
import { normalizeArabic } from '@/lib/ai/normalize-ar';
import { retrievalQuery } from '@/lib/ai/query';
import { getPrompt } from '@/lib/ai/prompts';
import { REFUSAL_SENTENCE } from '@/lib/ai/prompts/v1';
import { buildRateLimitKey, checkRateLimit, type RateLimitStore } from '@/lib/ai/rate-limit';
import type { Citation, RetrievedChunk } from '@/lib/ai/types';
import { isUpstreamError } from '@/lib/ai/upstream';
import { logEvent, safeErrorMessage } from '@/lib/ai/log';
import { logUsage, type RefusalKind, type UsageLogRow, type UsageLogStore } from '@/lib/ai/usage-log';

export type AskErrorCode =
  | 'INVALID_INPUT'
  | 'RATE_LIMITED'
  | 'UPSTREAM_LLM'
  | 'UPSTREAM_DB'
  | 'TIMEOUT'
  | 'UNAVAILABLE'
  /** The AI provider is rate limited, out of quota or down; retry after a while. */
  | 'BUSY';

/** Error raised before streaming starts; the route maps it to an HTTP status. */
export class AskError extends Error {
  constructor(
    readonly code: AskErrorCode,
    message: string,
    readonly retryAfterSeconds?: number
  ) {
    super(message);
    this.name = 'AskError';
  }
}

export type AskEvent =
  | { t: 'delta'; v: string }
  | {
      t: 'done';
      refused: boolean;
      citations: Citation[];
      cached: boolean;
      /** Answer had no valid citation marker (client shows a subtle note). */
      noCitation?: boolean;
    }
  | { t: 'error'; code: AskErrorCode; retryAfter?: number };

export interface AskServiceConfig {
  topN: number;
  candidates: number;
  similarityThreshold: number;
  /** Share of question lexemes a chunk must contain to count as keyword evidence. */
  keywordCoverageThreshold: number;
  perMinute: number;
  perDay: number;
  ipSalt: string;
  promptVersion: string;
  cacheEnabled: boolean;
  maxOutputTokens: number;
  temperature: number;
  llmTimeoutMs: number;
}

export interface AskDeps {
  llm: LlmAdapter;
  embeddings: EmbeddingsAdapter;
  store: VectorStore;
  rateLimit: RateLimitStore;
  cache: QaCacheStore;
  usageLog: UsageLogStore;
  config: AskServiceConfig;
  now?: () => number;
}

export interface AskInput {
  subjectId: string;
  question: string;
  deviceId: string;
  ip: string;
  /** Correlates usage_log, feedback and server logs for one request. */
  requestId?: string;
  signal?: AbortSignal;
  /** Optional observer for evaluation and debugging; never affects the answer. */
  onRetrieved?: (info: { chunks: RetrievedChunk[]; refusedByGuard: boolean }) => void;
}

export const DEFAULT_KEYWORD_COVERAGE_THRESHOLD = 0.7;
export const DEFAULT_LLM_TIMEOUT_MS = 30_000;

/**
 * Guard (section 4.1 step 6): refuse without calling the LLM when nothing was
 * retrieved, or when semantic similarity is low AND no chunk has keyword evidence.
 */
export function shouldRefuseByRetrieval(
  chunks: readonly RetrievedChunk[],
  similarityThreshold: number,
  keywordCoverageThreshold: number
): boolean {
  if (chunks.length === 0) return true;
  const topSimilarity = Math.max(...chunks.map((c) => c.similarity));
  if (topSimilarity >= similarityThreshold) return false;
  const keywordEvidence = chunks.some((c) => (c.keywordCoverage ?? 0) >= keywordCoverageThreshold);
  return !keywordEvidence;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'unknown error';
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message));
}

/**
 * Run steps 2–6 (rate limit, cache, embed, search, guard) eagerly, so failures surface
 * as `AskError` before any byte is streamed, then return the event stream (steps 7–10).
 */
export async function startAsk(input: AskInput, deps: AskDeps): Promise<AsyncIterable<AskEvent>> {
  const { config } = deps;
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const baseLog = {
    subjectId: input.subjectId,
    promptVersion: config.promptVersion,
    requestId: input.requestId,
  };
  const latency = () => Math.max(0, Math.round(now() - startedAt));

  /** Persist the usage row and emit one structured summary line (no question text). */
  const record = (row: UsageLogRow): void => {
    logUsage(deps.usageLog, row);
    logEvent(row.errorCode && row.errorCode !== 'no_citation' ? 'warn' : 'info', 'ask.complete', {
      requestId: row.requestId,
      subjectId: row.subjectId,
      promptVersion: row.promptVersion,
      model: row.model,
      cacheHit: row.cacheHit,
      refused: row.refused,
      refusalKind: row.refusalKind,
      topSimilarity: row.topSimilarity === undefined ? undefined : Number(row.topSimilarity.toFixed(3)),
      latencyMs: row.latencyMs,
      tokensIn: row.tokensIn,
      tokensOut: row.tokensOut,
      errorCode: row.errorCode,
    });
  };

  const failEarly = (code: AskErrorCode, message: string, retryAfterSeconds?: number): never => {
    record({
      ...baseLog,
      cacheHit: false,
      refused: false,
      latencyMs: latency(),
      errorCode: code,
    });
    throw new AskError(code, message, retryAfterSeconds);
  };

  // 2. Rate limit. A limiter failure fails closed (503) so the LLM is never called unmetered.
  let decision;
  try {
    decision = await checkRateLimit(
      deps.rateLimit,
      buildRateLimitKey(input.ip, config.ipSalt, input.deviceId),
      { perMinute: config.perMinute, perDay: config.perDay }
    );
  } catch (err) {
    return failEarly('UNAVAILABLE', `rate limiter unavailable: ${errorMessage(err)}`);
  }
  if (!decision.allowed) {
    return failEarly('RATE_LIMITED', 'rate limit exceeded', decision.retryAfterSeconds);
  }

  const questionNorm = normalizeArabic(input.question);
  const cacheKey = {
    subjectId: input.subjectId,
    questionNorm,
    promptVersion: config.promptVersion,
  };

  // 3. Cache lookup. A cache failure is not fatal: answer without it.
  if (config.cacheEnabled) {
    try {
      const hit = await deps.cache.get(cacheKey);
      if (hit) {
        record({
          ...baseLog,
          cacheHit: true,
          refused: false,
          latencyMs: latency(),
        });
        return (async function* cached(): AsyncGenerator<AskEvent> {
          yield { t: 'delta', v: hit.text };
          yield { t: 'done', refused: false, citations: hit.citations, cached: true };
        })();
      }
    } catch (err) {
      logEvent('warn', 'cache.read_failed', { requestId: input.requestId, error: safeErrorMessage(err) });
    }
  }

  // Search uses the question without fill-in instructions or blanks; the model sees the original.
  const searchText = retrievalQuery(input.question);

  // 4. Embed the question (AI provider).
  let queryEmbedding: number[];
  try {
    queryEmbedding = await deps.embeddings.embedQuery(searchText);
  } catch (err) {
    if (isUpstreamError(err)) {
      return failEarly('BUSY', `embeddings ${err.kind}: ${err.message}`, err.retryAfterSeconds);
    }
    return failEarly('UPSTREAM_LLM', `embedding failed: ${errorMessage(err)}`);
  }

  // 5. Hybrid search (database).
  let chunks: RetrievedChunk[];
  try {
    chunks = await deps.store.hybridSearch({
      subjectId: input.subjectId,
      queryTextNorm: normalizeArabic(searchText),
      queryEmbedding,
      candidates: config.candidates,
      limit: config.topN,
    });
  } catch (err) {
    return failEarly('UPSTREAM_DB', `retrieval failed: ${errorMessage(err)}`);
  }
  const topSimilarity = chunks.length ? Math.max(...chunks.map((c) => c.similarity)) : undefined;

  // 6. Guard: refuse without an LLM call.
  const refusedByGuard = shouldRefuseByRetrieval(
    chunks,
    config.similarityThreshold,
    config.keywordCoverageThreshold
  );
  input.onRetrieved?.({ chunks, refusedByGuard });
  if (refusedByGuard) {
    record({
      ...baseLog,
      cacheHit: false,
      refused: true,
      refusalKind: 'low_similarity',
      latencyMs: latency(),
      topSimilarity,
    });
    return (async function* refuse(): AsyncGenerator<AskEvent> {
      yield { t: 'delta', v: REFUSAL_SENTENCE };
      yield { t: 'done', refused: true, citations: [], cached: false };
    })();
  }

  // 7–10. Stream the LLM answer, validate citations, cache, log.
  return (async function* generate(): AsyncGenerator<AskEvent> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.llmTimeoutMs);
    const onClientAbort = () => controller.abort();
    input.signal?.addEventListener('abort', onClientAbort, { once: true });

    let text = '';
    let tokensIn: number | undefined;
    let tokensOut: number | undefined;
    let errorCode: AskErrorCode | undefined;
    let retryAfter: number | undefined;

    try {
      const prompt = getPrompt(config.promptVersion);
      const stream = deps.llm.generate({
        system: prompt.system,
        user: prompt.buildUserMessage(input.question, chunks),
        maxOutputTokens: config.maxOutputTokens,
        temperature: config.temperature,
        signal: controller.signal,
      });
      for await (const event of stream) {
        if (event.type === 'text') {
          text += event.delta;
          yield { t: 'delta', v: event.delta };
        } else if (event.type === 'usage') {
          tokensIn = event.tokensIn;
          tokensOut = event.tokensOut;
        }
      }
      if (controller.signal.aborted) {
        errorCode = 'TIMEOUT';
      }
    } catch (err) {
      if (isUpstreamError(err)) {
        errorCode = 'BUSY';
        retryAfter = err.retryAfterSeconds;
      } else {
        errorCode = controller.signal.aborted || isAbortError(err) ? 'TIMEOUT' : 'UPSTREAM_LLM';
      }
      logEvent('warn', 'llm.failed', {
        requestId: input.requestId,
        errorCode,
        upstreamKind: isUpstreamError(err) ? err.kind : undefined,
        error: safeErrorMessage(err),
      });
    } finally {
      clearTimeout(timeout);
      input.signal?.removeEventListener('abort', onClientAbort);
    }

    if (errorCode) {
      record({
        ...baseLog,
        cacheHit: false,
        refused: false,
        model: deps.llm.model,
        tokensIn,
        tokensOut,
        latencyMs: latency(),
        topSimilarity,
        errorCode,
      });
      yield { t: 'error', code: errorCode, ...(retryAfter ? { retryAfter } : {}) };
      return;
    }

    const refused = isRefusalAnswer(text);
    let citations: Citation[] = [];
    if (!refused && validMarkers(text, chunks.length).length > 0) {
      try {
        const books = await deps.store.getBooks(chunks.map((c) => c.bookId));
        citations = buildCitations(text, chunks, books);
      } catch (err) {
        // Citations still come from the retrieved chunks; only book titles are missing.
        logEvent('warn', 'books.lookup_failed', { requestId: input.requestId, error: safeErrorMessage(err) });
        citations = buildCitations(text, chunks, {});
      }
    }
    const noCitation = !refused && citations.length === 0;
    const refusalKind: RefusalKind | undefined = refused ? 'model_declined' : undefined;

    if (
      shouldCache({
        enabled: config.cacheEnabled,
        refused,
        citationCount: citations.length,
        text,
      }) &&
      citations.every((c) => c.bookTitle)
    ) {
      deps.cache.put(cacheKey, { text, citations }, deps.llm.model).catch((err: unknown) => {
        logEvent('warn', 'cache.write_failed', { requestId: input.requestId, error: safeErrorMessage(err) });
      });
    }

    record({
      ...baseLog,
      cacheHit: false,
      refused,
      refusalKind,
      model: deps.llm.model,
      tokensIn,
      tokensOut,
      latencyMs: latency(),
      topSimilarity,
      errorCode: noCitation ? 'no_citation' : undefined,
    });

    yield {
      t: 'done',
      refused,
      citations,
      cached: false,
      ...(noCitation ? { noCitation: true } : {}),
    };
  })();
}
