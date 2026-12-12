import { afterEach, describe, expect, it, vi } from 'vitest';
import { startAsk, type AskDeps } from '@/lib/ai/ask.service';
import { formatLogLine, safeErrorMessage } from '@/lib/ai/log';

describe('formatLogLine', () => {
  it('emits one JSON object with the event and drops undefined fields', () => {
    const line = formatLogLine('info', 'ask.complete', { requestId: 'r1', model: undefined, refused: false }, new Date(0));
    expect(JSON.parse(line)).toEqual({
      ts: '1970-01-01T00:00:00.000Z',
      level: 'info',
      svc: 'murshid',
      event: 'ask.complete',
      requestId: 'r1',
      refused: false,
    });
  });
});

describe('safeErrorMessage', () => {
  it('strips row data Postgres echoes back and caps the length', () => {
    const msg = safeErrorMessage(
      new Error('new row violates check constraint "x". Failing row contains (1, history, ما هي الثورة؟)')
    );
    expect(msg).toBe('new row violates check constraint "x".');
    expect(safeErrorMessage(new Error('a'.repeat(500))).length).toBeLessThanOrEqual(301);
  });
});

describe('ask.complete log line', () => {
  afterEach(() => vi.restoreAllMocks());

  it('carries the request id and never the question text', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.push(l));
    vi.spyOn(console, 'warn').mockImplementation((l: string) => void lines.push(l));

    const question = 'سؤال سري جداً عن الثورة المهدية';
    const deps: AskDeps = {
      llm: {
        model: 'fake',
        async *generate() {
          yield { type: 'text' as const, delta: 'الإجابة [1]' };
          yield { type: 'done' as const };
        },
      },
      embeddings: { model: 'e', dimensions: 1, embedQuery: async () => [1] },
      store: {
        hybridSearch: async () => [
          { id: 1, bookId: 'b', kind: 'text', content: 'نص', printedPage: '6', similarity: 0.9, score: 0.1 },
        ],
        getBooks: async () => ({ b: { title: 'كتاب', driveId: 'd' } }),
      },
      rateLimit: { hit: async () => ({ allowed: true, minuteCount: 1, dayCount: 1 }) },
      cache: { get: async () => null, put: async () => {} },
      usageLog: { insert: async () => {} },
      config: {
        topN: 6, candidates: 20, similarityThreshold: 0.55, keywordCoverageThreshold: 0.6,
        perMinute: 5, perDay: 30, ipSalt: 's', promptVersion: 'v2', cacheEnabled: true,
        maxOutputTokens: 100, temperature: 0, llmTimeoutMs: 5000,
      },
    };
    const stream = await startAsk(
      { subjectId: 'history', question, deviceId: 'device-1234', ip: '1.2.3.4', requestId: 'req-42' },
      deps
    );
    for await (const _ of stream) {
      /* drain */
    }

    const complete = lines.map((l) => JSON.parse(l)).find((o) => o.event === 'ask.complete');
    expect(complete).toMatchObject({ requestId: 'req-42', subjectId: 'history', refused: false, cacheHit: false });
    expect(lines.join('\n')).not.toContain('سؤال سري');
    expect(lines.join('\n')).not.toContain('1.2.3.4');
    expect(lines.join('\n')).not.toContain('device-1234');
  });
});
