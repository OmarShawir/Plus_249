import type { EmbeddingsAdapter } from '@/lib/ai/adapters/embeddings/types';
import type { LlmAdapter, LlmEvent } from '@/lib/ai/adapters/llm/types';
import { UpstreamError, isUpstreamError } from '@/lib/ai/upstream';

/**
 * Resilience for upstream AI calls (Phase 6, item 8):
 * - one quick retry for transient failures, only before any output was streamed;
 * - a circuit breaker that, after repeated failures (or a quota error), stops calling
 *   the provider for a cooldown and fails fast, saving latency and quota.
 *
 * The breaker lives in memory, so each server instance keeps its own state. That is
 * enough to stop one instance from hammering a provider that is already refusing.
 */

export interface BreakerOptions {
  /** Consecutive upstream failures that open the circuit. */
  failureThreshold: number;
  /** Minimum time the circuit stays open. */
  cooldownMs: number;
  now?: () => number;
}

export type BreakerState = 'closed' | 'open' | 'half_open';

export class CircuitBreaker {
  private failures = 0;
  private openUntil = 0;
  private lastError: UpstreamError | null = null;
  private readonly now: () => number;

  constructor(
    readonly name: string,
    private readonly opts: BreakerOptions
  ) {
    this.now = opts.now ?? Date.now;
  }

  state(): BreakerState {
    if (this.openUntil === 0) return 'closed';
    return this.now() < this.openUntil ? 'open' : 'half_open';
  }

  /** Throw a fast-fail `UpstreamError` while the circuit is open. */
  check(): void {
    const remainingMs = this.openUntil - this.now();
    if (remainingMs > 0) {
      throw new UpstreamError(
        this.lastError?.kind ?? 'server',
        this.name,
        `${this.name} circuit open`,
        Math.ceil(remainingMs / 1000)
      );
    }
  }

  recordSuccess(): void {
    this.failures = 0;
    this.openUntil = 0;
    this.lastError = null;
  }

  recordFailure(err: UpstreamError): void {
    this.failures += 1;
    this.lastError = err;
    // A quota error will not clear by retrying: open at once. Otherwise open after
    // `failureThreshold` failures; after a cooldown (half-open) one failure reopens it.
    if (err.kind === 'quota' || this.failures >= this.opts.failureThreshold) {
      const waitMs = Math.max(this.opts.cooldownMs, (err.retryAfterSeconds ?? 0) * 1000);
      this.openUntil = this.now() + waitMs;
    }
  }
}

export interface RetryOptions {
  /** Extra attempts after the first one. */
  retries: number;
  delayMs: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryDelayMs(err: UpstreamError, opts: RetryOptions): number {
  return Math.max(opts.delayMs, (err.retryAfterSeconds ?? 0) * 1000);
}

/** Wrap embeddings with a breaker and a quick retry. */
export function resilientEmbeddings(
  inner: EmbeddingsAdapter,
  breaker: CircuitBreaker,
  retry: RetryOptions
): EmbeddingsAdapter {
  const sleep = retry.sleep ?? defaultSleep;
  return {
    model: inner.model,
    dimensions: inner.dimensions,
    async embedQuery(text: string): Promise<number[]> {
      breaker.check();
      for (let attempt = 0; ; attempt++) {
        try {
          const values = await inner.embedQuery(text);
          breaker.recordSuccess();
          return values;
        } catch (err) {
          if (!isUpstreamError(err)) throw err;
          if (err.retryable && attempt < retry.retries) {
            await sleep(retryDelayMs(err, retry));
            continue;
          }
          breaker.recordFailure(err);
          throw err;
        }
      }
    },
  };
}

/**
 * Wrap the LLM with a breaker and a quick retry. A retry only happens when the call
 * fails before the first event, so a student never sees a duplicated partial answer.
 */
export function resilientLlm(inner: LlmAdapter, breaker: CircuitBreaker, retry: RetryOptions): LlmAdapter {
  const sleep = retry.sleep ?? defaultSleep;
  return {
    model: inner.model,
    async *generate(input): AsyncGenerator<LlmEvent> {
      breaker.check();
      for (let attempt = 0; ; attempt++) {
        const iterator = inner.generate(input)[Symbol.asyncIterator]();
        let first: IteratorResult<LlmEvent>;
        try {
          first = await iterator.next();
        } catch (err) {
          if (!isUpstreamError(err)) throw err;
          if (err.retryable && attempt < retry.retries && !input.signal?.aborted) {
            await sleep(retryDelayMs(err, retry));
            continue;
          }
          breaker.recordFailure(err);
          throw err;
        }

        // The provider accepted the request.
        breaker.recordSuccess();
        try {
          if (first.done) return;
          yield first.value;
          for (;;) {
            const next = await iterator.next();
            if (next.done) return;
            yield next.value;
          }
        } catch (err) {
          if (isUpstreamError(err)) breaker.recordFailure(err);
          throw err;
        } finally {
          await iterator.return?.();
        }
      }
    },
  };
}
