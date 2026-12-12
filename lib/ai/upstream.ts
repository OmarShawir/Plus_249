/**
 * Provider-neutral upstream failures. Adapters translate vendor errors into
 * `UpstreamError` so core code (retry, circuit breaker, ask service) never
 * depends on a vendor's error format.
 */

/**
 * - `rate_limit`: short-term limit (per minute); usually clears in seconds.
 * - `quota`: long-term quota exhausted (per day / billing); retrying soon is pointless.
 * - `server`: provider-side 5xx or overload.
 */
export type UpstreamKind = 'rate_limit' | 'quota' | 'server';

/** Longest wait that is still worth a quick in-request retry. */
export const MAX_INLINE_RETRY_SECONDS = 2;

export class UpstreamError extends Error {
  constructor(
    readonly kind: UpstreamKind,
    readonly provider: string,
    message: string,
    readonly retryAfterSeconds?: number
  ) {
    super(message);
    this.name = 'UpstreamError';
  }

  /** Worth one quick retry inside the same request. */
  get retryable(): boolean {
    if (this.kind === 'server') return true;
    if (this.kind === 'rate_limit') return (this.retryAfterSeconds ?? 0) <= MAX_INLINE_RETRY_SECONDS;
    return false;
  }
}

export function isUpstreamError(err: unknown): err is UpstreamError {
  return err instanceof UpstreamError;
}
