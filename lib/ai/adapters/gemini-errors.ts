import { UpstreamError } from '@/lib/ai/upstream';

/** Wait used when Gemini reports a daily quota without a retry hint. */
const DAILY_QUOTA_RETRY_SECONDS = 3600;
const DEFAULT_RATE_LIMIT_RETRY_SECONDS = 20;
const DEFAULT_SERVER_RETRY_SECONDS = 10;

function statusOf(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === 'number') return status;
  // Some SDK paths only keep the HTTP code inside the JSON message.
  const match = err instanceof Error ? /"code"\s*:\s*(\d{3})/.exec(err.message) : null;
  return match ? Number(match[1]) : undefined;
}

function retryDelaySeconds(message: string): number | undefined {
  const match = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(message);
  return match ? Math.ceil(Number(match[1])) : undefined;
}

/**
 * Translate a Gemini SDK error into an `UpstreamError` for 429/5xx.
 * Anything else (aborts, 4xx configuration errors) is returned unchanged.
 */
export function toUpstreamError(err: unknown, provider = 'gemini'): unknown {
  if (!(err instanceof Error)) return err;
  const status = statusOf(err);
  const message = err.message;

  if (status === 429 || /RESOURCE_EXHAUSTED/.test(message)) {
    const hint = retryDelaySeconds(message);
    if (/PerDay/i.test(message)) {
      return new UpstreamError('quota', provider, 'daily quota exhausted', hint ?? DAILY_QUOTA_RETRY_SECONDS);
    }
    return new UpstreamError('rate_limit', provider, 'rate limited', hint ?? DEFAULT_RATE_LIMIT_RETRY_SECONDS);
  }
  if (status !== undefined && status >= 500 && status <= 599) {
    return new UpstreamError('server', provider, `server error ${status}`, DEFAULT_SERVER_RETRY_SECONDS);
  }
  return err;
}
