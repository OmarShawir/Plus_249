import { describe, expect, it } from 'vitest';
import { toUpstreamError } from '@/lib/ai/adapters/gemini-errors';
import type { LlmAdapter, LlmEvent } from '@/lib/ai/adapters/llm/types';
import { CircuitBreaker, resilientEmbeddings, resilientLlm } from '@/lib/ai/resilience';
import { UpstreamError } from '@/lib/ai/upstream';

const noSleep = async () => {};
const rateLimited = (s = 1) => new UpstreamError('rate_limit', 'test', 'rate limited', s);
const serverDown = () => new UpstreamError('server', 'test', 'server error 503', 10);

function clock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}

describe('toUpstreamError (Gemini)', () => {
  const apiError = (status: number, message: string) => Object.assign(new Error(message), { status });

  it('maps a per-minute 429 to rate_limit with the retryDelay hint', () => {
    const err = toUpstreamError(
      apiError(429, '{"error":{"code":429,"details":[{"retryDelay":"23s"}],"quotaId":"PerMinute"}}')
    );
    expect(err).toMatchObject({ kind: 'rate_limit', retryAfterSeconds: 23 });
  });

  it('maps a per-day 429 to quota', () => {
    const err = toUpstreamError(apiError(429, 'quotaId: GenerateRequestsPerDayPerProjectPerModel'));
    expect(err).toMatchObject({ kind: 'quota', retryAfterSeconds: 3600 });
  });

  it('reads the status code from a JSON message and maps 5xx to server', () => {
    expect(toUpstreamError(new Error('{"error":{"code":503,"status":"UNAVAILABLE"}}'))).toMatchObject({
      kind: 'server',
    });
  });

  it('leaves configuration errors and aborts unchanged', () => {
    const notFound = apiError(404, 'model not found');
    expect(toUpstreamError(notFound)).toBe(notFound);
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    expect(toUpstreamError(abort)).toBe(abort);
  });
});

describe('CircuitBreaker', () => {
  it('opens after the failure threshold, fails fast, then half-opens after the cooldown', () => {
    const c = clock();
    const breaker = new CircuitBreaker('llm', { failureThreshold: 2, cooldownMs: 30_000, now: c.now });
    breaker.recordFailure(serverDown());
    expect(breaker.state()).toBe('closed');
    breaker.recordFailure(serverDown());
    expect(breaker.state()).toBe('open');
    expect(() => breaker.check()).toThrow(UpstreamError);

    c.advance(30_001);
    expect(breaker.state()).toBe('half_open');
    expect(() => breaker.check()).not.toThrow();
    breaker.recordFailure(serverDown()); // one failure while half-open reopens it
    expect(breaker.state()).toBe('open');
    c.advance(30_001);
    breaker.recordSuccess();
    expect(breaker.state()).toBe('closed');
  });

  it('opens at once on a quota error and honours the provider retry hint', () => {
    const c = clock();
    const breaker = new CircuitBreaker('llm', { failureThreshold: 5, cooldownMs: 30_000, now: c.now });
    breaker.recordFailure(new UpstreamError('quota', 'test', 'daily quota', 3600));
    c.advance(60_000);
    expect(breaker.state()).toBe('open');
    try {
      breaker.check();
    } catch (err) {
      expect(err).toMatchObject({ kind: 'quota', retryAfterSeconds: 3540 });
    }
  });
});

describe('resilientEmbeddings', () => {
  it('retries a transient failure once', async () => {
    let calls = 0;
    const inner = {
      model: 'e',
      dimensions: 2,
      embedQuery: async () => {
        calls += 1;
        if (calls === 1) throw serverDown();
        return [1, 2];
      },
    };
    const breaker = new CircuitBreaker('e', { failureThreshold: 3, cooldownMs: 1000 });
    const adapter = resilientEmbeddings(inner, breaker, { retries: 1, delayMs: 0, sleep: noSleep });
    await expect(adapter.embedQuery('q')).resolves.toEqual([1, 2]);
    expect(calls).toBe(2);
  });

  it('does not retry a long rate limit and stops calling once the breaker is open', async () => {
    let calls = 0;
    const inner = {
      model: 'e',
      dimensions: 2,
      embedQuery: async (): Promise<number[]> => {
        calls += 1;
        throw rateLimited(30);
      },
    };
    const breaker = new CircuitBreaker('e', { failureThreshold: 2, cooldownMs: 1000 });
    const adapter = resilientEmbeddings(inner, breaker, { retries: 1, delayMs: 0, sleep: noSleep });
    await expect(adapter.embedQuery('q')).rejects.toBeInstanceOf(UpstreamError);
    await expect(adapter.embedQuery('q')).rejects.toBeInstanceOf(UpstreamError);
    expect(calls).toBe(2);
    await expect(adapter.embedQuery('q')).rejects.toMatchObject({ message: 'e circuit open' });
    expect(calls).toBe(2);
  });

  it('passes non-upstream errors through without touching the breaker', async () => {
    const inner = {
      model: 'e',
      dimensions: 2,
      embedQuery: async (): Promise<number[]> => {
        throw new Error('bad vector');
      },
    };
    const breaker = new CircuitBreaker('e', { failureThreshold: 1, cooldownMs: 1000 });
    const adapter = resilientEmbeddings(inner, breaker, { retries: 1, delayMs: 0, sleep: noSleep });
    await expect(adapter.embedQuery('q')).rejects.toThrow('bad vector');
    expect(breaker.state()).toBe('closed');
  });
});

describe('resilientLlm', () => {
  async function collect(it: AsyncIterable<LlmEvent>) {
    const out: LlmEvent[] = [];
    for await (const e of it) out.push(e);
    return out;
  }
  const input = { system: 's', user: 'u', maxOutputTokens: 10, temperature: 0 };

  it('retries when the call fails before the first event', async () => {
    let calls = 0;
    const inner: LlmAdapter = {
      model: 'm',
      async *generate() {
        calls += 1;
        if (calls === 1) throw rateLimited(1);
        yield { type: 'text', delta: 'نعم' };
        yield { type: 'done' };
      },
    };
    const breaker = new CircuitBreaker('llm', { failureThreshold: 3, cooldownMs: 1000 });
    const events = await collect(resilientLlm(inner, breaker, { retries: 1, delayMs: 0, sleep: noSleep }).generate(input));
    expect(events).toEqual([{ type: 'text', delta: 'نعم' }, { type: 'done' }]);
    expect(calls).toBe(2);
  });

  it('never retries after text was streamed, so answers are not duplicated', async () => {
    let calls = 0;
    const inner: LlmAdapter = {
      model: 'm',
      async *generate() {
        calls += 1;
        yield { type: 'text', delta: 'جزء' };
        throw serverDown();
      },
    };
    const breaker = new CircuitBreaker('llm', { failureThreshold: 3, cooldownMs: 1000 });
    const seen: LlmEvent[] = [];
    await expect(
      (async () => {
        for await (const e of resilientLlm(inner, breaker, { retries: 1, delayMs: 0, sleep: noSleep }).generate(input)) {
          seen.push(e);
        }
      })()
    ).rejects.toBeInstanceOf(UpstreamError);
    expect(calls).toBe(1);
    expect(seen).toEqual([{ type: 'text', delta: 'جزء' }]);
  });
});
