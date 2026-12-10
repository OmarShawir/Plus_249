import { describe, expect, it } from 'vitest';
import {
  buildRateLimitKey,
  checkRateLimit,
  extractClientIp,
  type RateLimitStore,
} from '@/lib/ai/rate-limit';

function store(minuteCount: number, dayCount: number, allowed: boolean): RateLimitStore {
  return { hit: async () => ({ allowed, minuteCount, dayCount }) };
}

describe('buildRateLimitKey', () => {
  it('hashes the IP with the salt and never contains the raw IP', () => {
    const key = buildRateLimitKey('203.0.113.7', 'salt', 'device-1234');
    expect(key).toMatch(/^[0-9a-f]{64}:device-1234$/);
    expect(key).not.toContain('203.0.113.7');
  });

  it('changes when the salt changes', () => {
    expect(buildRateLimitKey('1.1.1.1', 'a', 'device-1234')).not.toBe(
      buildRateLimitKey('1.1.1.1', 'b', 'device-1234')
    );
  });

  it('replaces malformed device ids', () => {
    expect(buildRateLimitKey('1.1.1.1', 's', 'bad id; drop')).toMatch(/:invalid-device$/);
  });
});

describe('extractClientIp', () => {
  it('takes the first x-forwarded-for entry, then x-real-ip, then unknown', () => {
    expect(extractClientIp(new Headers({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }))).toBe('203.0.113.7');
    expect(extractClientIp(new Headers({ 'x-real-ip': '198.51.100.2' }))).toBe('198.51.100.2');
    expect(extractClientIp(new Headers())).toBe('unknown');
  });
});

describe('checkRateLimit', () => {
  const limits = { perMinute: 5, perDay: 30 };
  const now = new Date(Date.UTC(2026, 11, 11, 10, 0, 45));

  it('allows and reports remaining quota', async () => {
    const res = await checkRateLimit(store(2, 10, true), 'k', limits, now);
    expect(res).toEqual({ allowed: true, remainingMinute: 3, remainingDay: 20 });
  });

  it('retries after the minute window when the minute limit is hit', async () => {
    const res = await checkRateLimit(store(6, 10, false), 'k', limits, now);
    expect(res.allowed).toBe(false);
    expect(res.retryAfterSeconds).toBe(15);
  });

  it('retries after the UTC day when the daily limit is hit', async () => {
    const res = await checkRateLimit(store(1, 31, false), 'k', limits, now);
    expect(res.retryAfterSeconds).toBe(14 * 3600 - 45);
  });
});
