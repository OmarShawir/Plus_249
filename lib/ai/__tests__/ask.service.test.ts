import { describe, expect, it } from 'vitest';
import {
  AskError,
  shouldRefuseByRetrieval,
  startAsk,
  type AskDeps,
  type AskEvent,
} from '@/lib/ai/ask.service';
import type { CacheKey, CachedAnswer } from '@/lib/ai/cache';
import { REFUSAL_SENTENCE } from '@/lib/ai/prompts/v1';
import type { RetrievedChunk } from '@/lib/ai/types';
import { UpstreamError } from '@/lib/ai/upstream';
import type { UsageLogRow } from '@/lib/ai/usage-log';

function chunk(id: number, similarity: number, extra: Partial<RetrievedChunk> = {}): RetrievedChunk {
  return {
    id,
    bookId: 'book-1',
    kind: 'text',
    content: `نص المقطع ${id}`,
    printedPage: String(20 + id),
    similarity,
    score: 0.03,
    ...extra,
  };
}

interface FakeOptions {
  chunks?: RetrievedChunk[];
  answer?: string[];
  llmError?: Error;
  searchError?: Error;
  embedError?: Error;
  limiter?: { allowed: boolean; minuteCount: number; dayCount: number } | Error;
  cached?: CachedAnswer;
}

function makeDeps(opts: FakeOptions = {}) {
  const logs: UsageLogRow[] = [];
  const cacheWrites: Array<{ key: CacheKey; answer: CachedAnswer }> = [];
  let llmCalls = 0;
  const deps: AskDeps = {
    llm: {
      model: 'fake-llm',
      async *generate() {
        llmCalls += 1;
        if (opts.llmError) throw opts.llmError;
        for (const delta of opts.answer ?? ['الإجابة [1]']) {
          yield { type: 'text' as const, delta };
        }
        yield { type: 'usage' as const, tokensIn: 100, tokensOut: 20 };
        yield { type: 'done' as const };
      },
    },
    embeddings: {
      model: 'fake-embed',
      dimensions: 3,
      embedQuery: async () => {
        if (opts.embedError) throw opts.embedError;
        return [0.1, 0.2, 0.3];
      },
    },
    store: {
      hybridSearch: async () => {
        if (opts.searchError) throw opts.searchError;
        return opts.chunks ?? [chunk(1, 0.82), chunk(2, 0.7)];
      },
      getBooks: async () => ({ 'book-1': { title: 'كتاب التاريخ', driveId: 'drive-1' } }),
    },
    rateLimit: {
      hit: async () => {
        const l = opts.limiter ?? { allowed: true, minuteCount: 1, dayCount: 1 };
        if (l instanceof Error) throw l;
        return l;
      },
    },
    cache: {
      get: async () => opts.cached ?? null,
      put: async (key, answer) => {
        cacheWrites.push({ key, answer });
      },
    },
    usageLog: { insert: async (row) => void logs.push(row) },
    config: {
      topN: 6,
      candidates: 20,
      similarityThreshold: 0.55,
      keywordCoverageThreshold: 0.6,
      perMinute: 5,
      perDay: 30,
      ipSalt: 'salt',
      promptVersion: 'v1',
      cacheEnabled: true,
      maxOutputTokens: 700,
      temperature: 0.2,
      llmTimeoutMs: 5_000,
    },
  };
  return { deps, logs, cacheWrites, llmCalls: () => llmCalls };
}

const input = { subjectId: 'history', question: 'متى قامت الثورة المهدية؟', deviceId: 'device-1234', ip: '1.2.3.4' };

async function collect(stream: AsyncIterable<AskEvent>): Promise<AskEvent[]> {
  const events: AskEvent[] = [];
  for await (const e of stream) events.push(e);
  // let fire-and-forget promises settle
  await new Promise((r) => setTimeout(r, 0));
  return events;
}

function done(events: AskEvent[]) {
  const last = events[events.length - 1];
  if (last.t !== 'done') throw new Error(`expected done, got ${JSON.stringify(last)}`);
  return last;
}

describe('shouldRefuseByRetrieval', () => {
  it('refuses with no chunks', () => {
    expect(shouldRefuseByRetrieval([], 0.55, 0.6)).toBe(true);
  });
  it('accepts high similarity', () => {
    expect(shouldRefuseByRetrieval([chunk(1, 0.6)], 0.55, 0.6)).toBe(false);
  });
  it('accepts low similarity when a chunk has keyword evidence', () => {
    expect(shouldRefuseByRetrieval([chunk(1, 0.4, { keywordCoverage: 0.75 })], 0.55, 0.6)).toBe(false);
  });
  it('refuses low similarity without keyword evidence', () => {
    expect(shouldRefuseByRetrieval([chunk(1, 0.4, { keywordCoverage: 0.2 })], 0.55, 0.6)).toBe(true);
  });
});

describe('startAsk', () => {
  it('streams a cited answer, caches it, and logs usage', async () => {
    const f = makeDeps({ answer: ['قامت الثورة ', 'عام 1881م [1][2]'] });
    const events = await collect(await startAsk(input, f.deps));

    expect(events.filter((e) => e.t === 'delta').map((e) => (e as { v: string }).v).join('')).toBe(
      'قامت الثورة عام 1881م [1][2]'
    );
    const final = done(events);
    expect(final.refused).toBe(false);
    expect(final.cached).toBe(false);
    expect(final.citations.map((c) => [c.marker, c.chunkId, c.page, c.bookTitle])).toEqual([
      [1, 1, '21', 'كتاب التاريخ'],
      [2, 2, '22', 'كتاب التاريخ'],
    ]);
    expect(f.cacheWrites).toHaveLength(1);
    expect(f.cacheWrites[0].key.questionNorm).toBe('متي قامت الثورة المهدية؟');
    expect(f.logs).toEqual([
      expect.objectContaining({ cacheHit: false, refused: false, model: 'fake-llm', tokensIn: 100, tokensOut: 20 }),
    ]);
  });

  it('refuses by threshold without calling the LLM', async () => {
    const f = makeDeps({ chunks: [chunk(1, 0.3)] });
    const events = await collect(await startAsk(input, f.deps));
    expect(events[0]).toEqual({ t: 'delta', v: REFUSAL_SENTENCE });
    expect(done(events)).toEqual({ t: 'done', refused: true, citations: [], cached: false });
    expect(f.llmCalls()).toBe(0);
    expect(f.logs[0]).toMatchObject({ refused: true, refusalKind: 'low_similarity', topSimilarity: 0.3 });
  });

  it('marks a model-declined answer as refused and does not cache it', async () => {
    const f = makeDeps({ answer: [REFUSAL_SENTENCE] });
    const final = done(await collect(await startAsk(input, f.deps)));
    expect(final.refused).toBe(true);
    expect(final.citations).toEqual([]);
    expect(f.cacheWrites).toHaveLength(0);
    expect(f.logs[0]).toMatchObject({ refused: true, refusalKind: 'model_declined' });
  });

  it('flags an answer without valid citations and does not cache it', async () => {
    const f = makeDeps({ answer: ['إجابة بلا مراجع [9]'] });
    const final = done(await collect(await startAsk(input, f.deps)));
    expect(final.noCitation).toBe(true);
    expect(final.citations).toEqual([]);
    expect(f.cacheWrites).toHaveLength(0);
    expect(f.logs[0]).toMatchObject({ errorCode: 'no_citation' });
  });

  it('serves a cache hit without embedding or calling the LLM', async () => {
    const cachedAnswer: CachedAnswer = { text: 'إجابة محفوظة [1]', citations: [] };
    const f = makeDeps({ cached: cachedAnswer, searchError: new Error('should not search') });
    const events = await collect(await startAsk(input, f.deps));
    expect(events).toEqual([
      { t: 'delta', v: 'إجابة محفوظة [1]' },
      { t: 'done', refused: false, citations: [], cached: true },
    ]);
    expect(f.llmCalls()).toBe(0);
    expect(f.logs[0]).toMatchObject({ cacheHit: true });
  });

  it('throws RATE_LIMITED with retry-after before streaming', async () => {
    const f = makeDeps({ limiter: { allowed: false, minuteCount: 6, dayCount: 6 } });
    await expect(startAsk(input, f.deps)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await expect(startAsk(input, f.deps)).rejects.toBeInstanceOf(AskError);
    expect(f.llmCalls()).toBe(0);
  });

  it('fails closed with UNAVAILABLE when the limiter errors', async () => {
    const f = makeDeps({ limiter: new Error('db down') });
    await expect(startAsk(input, f.deps)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(f.llmCalls()).toBe(0);
  });

  it('maps a retrieval failure to UPSTREAM_DB', async () => {
    const f = makeDeps({ searchError: new Error('rpc failed') });
    await expect(startAsk(input, f.deps)).rejects.toMatchObject({ code: 'UPSTREAM_DB' });
  });

  it('emits an error event when the LLM fails mid-stream', async () => {
    const f = makeDeps({ llmError: new Error('500 from provider') });
    const events = await collect(await startAsk(input, f.deps));
    expect(events).toEqual([{ t: 'error', code: 'UPSTREAM_LLM' }]);
    expect(f.cacheWrites).toHaveLength(0);
    expect(f.logs[0]).toMatchObject({ errorCode: 'UPSTREAM_LLM' });
  });

  it('keeps answering when the cache read fails', async () => {
    const f = makeDeps();
    f.deps.cache.get = async () => {
      throw new Error('cache down');
    };
    const final = done(await collect(await startAsk(input, f.deps)));
    expect(final.refused).toBe(false);
    expect(final.citations.length).toBeGreaterThan(0);
  });

  it('maps a provider rate limit while embedding to BUSY with retry-after', async () => {
    const f = makeDeps({ embedError: new UpstreamError('rate_limit', 'gemini', 'rate limited', 20) });
    await expect(startAsk(input, f.deps)).rejects.toMatchObject({ code: 'BUSY', retryAfterSeconds: 20 });
    expect(f.llmCalls()).toBe(0);
  });

  it('maps any other embedding failure to UPSTREAM_LLM, not UPSTREAM_DB', async () => {
    const f = makeDeps({ embedError: new Error('bad response') });
    await expect(startAsk(input, f.deps)).rejects.toMatchObject({ code: 'UPSTREAM_LLM' });
  });

  it('emits BUSY with retryAfter when the LLM is out of quota', async () => {
    const f = makeDeps({ llmError: new UpstreamError('quota', 'gemini', 'daily quota exhausted', 3600) });
    const events = await collect(await startAsk(input, f.deps));
    expect(events).toEqual([{ t: 'error', code: 'BUSY', retryAfter: 3600 }]);
    expect(f.logs[0]).toMatchObject({ errorCode: 'BUSY' });
  });
});
