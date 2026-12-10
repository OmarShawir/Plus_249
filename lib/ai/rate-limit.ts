import { createHash } from 'node:crypto';

/** Storage behind the limiter (Supabase `rl_hit` RPC in production, a fake in tests). */
export interface RateLimitStore {
  hit(
    key: string,
    perMinute: number,
    perDay: number
  ): Promise<{ allowed: boolean; minuteCount: number; dayCount: number }>;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Seconds until the exceeded window resets (only when not allowed). */
  retryAfterSeconds?: number;
  remainingMinute: number;
  remainingDay: number;
}

const DEVICE_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

/** `sha256(ip + salt) + ':' + deviceId`; the raw IP is never stored. */
export function buildRateLimitKey(ip: string, salt: string, deviceId: string): string {
  const ipHash = createHash('sha256').update(`${ip}${salt}`).digest('hex');
  const safeDevice = DEVICE_ID_RE.test(deviceId) ? deviceId : 'invalid-device';
  return `${ipHash}:${safeDevice}`;
}

/**
 * Client IP from proxy headers. On Vercel, `x-forwarded-for` is set by the platform
 * and its first entry is the client. Falls back to `x-real-ip`, then 'unknown'.
 */
export function extractClientIp(headers: Pick<Headers, 'get'>): string {
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const real = headers.get('x-real-ip')?.trim();
  return real || 'unknown';
}

function secondsUntilNextMinute(now: Date): number {
  return Math.max(1, 60 - now.getUTCSeconds());
}

function secondsUntilNextUtcDay(now: Date): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

export async function checkRateLimit(
  store: RateLimitStore,
  key: string,
  limits: { perMinute: number; perDay: number },
  now: Date = new Date()
): Promise<RateLimitDecision> {
  const res = await store.hit(key, limits.perMinute, limits.perDay);
  const remainingMinute = Math.max(0, limits.perMinute - res.minuteCount);
  const remainingDay = Math.max(0, limits.perDay - res.dayCount);
  if (res.allowed) {
    return { allowed: true, remainingMinute, remainingDay };
  }
  const retryAfterSeconds =
    res.dayCount > limits.perDay ? secondsUntilNextUtcDay(now) : secondsUntilNextMinute(now);
  return { allowed: false, retryAfterSeconds, remainingMinute, remainingDay };
}
