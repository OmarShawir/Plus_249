import { z } from 'zod';
import { isMurshidEnabled } from '@/lib/ai/config';
import { logEvent, safeErrorMessage } from '@/lib/ai/log';
import { buildRateLimitKey, checkRateLimit, extractClientIp } from '@/lib/ai/rate-limit';
import { getRuntime, type MurshidRuntime } from '@/lib/ai/runtime';
import { isMurshidSubject } from '@/lib/ai/subjects';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_ANSWER_CHARS = 6000;
const MAX_NOTE_CHARS = 500;

function json(status: number, body: Record<string, unknown>, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

/** "الإجابة غير صحيحة": stores question + answer + optional note for the eval set. */
export async function POST(request: Request): Promise<Response> {
  if (!isMurshidEnabled()) return json(503, { error: 'DISABLED' });

  let rt: MurshidRuntime;
  try {
    rt = getRuntime();
  } catch (err) {
    logEvent('error', 'config.invalid', { error: safeErrorMessage(err) });
    return json(503, { error: 'UNAVAILABLE' });
  }

  const schema = z.object({
    subjectId: z.string().trim().min(1).max(64),
    question: z.string().trim().min(3).max(rt.config.rateLimit.maxQuestionChars),
    answer: z.string().trim().min(1).max(MAX_ANSWER_CHARS),
    citations: z.array(z.unknown()).max(20).default([]),
    note: z.string().trim().max(MAX_NOTE_CHARS).optional(),
    deviceId: z.string().trim().regex(/^[A-Za-z0-9-]{8,64}$/),
    requestId: z.string().uuid().optional(),
  });

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json(400, { error: 'INVALID_INPUT' });
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success || !isMurshidSubject(parsed.data.subjectId)) {
    return json(400, { error: 'INVALID_INPUT' });
  }
  const body = parsed.data;

  try {
    const key = `fb:${buildRateLimitKey(extractClientIp(request.headers), rt.config.rateLimit.ipSalt, body.deviceId)}`;
    const decision = await checkRateLimit(rt.deps.rateLimit, key, {
      perMinute: rt.config.rateLimit.perMinute,
      perDay: rt.config.rateLimit.perDay,
    });
    if (!decision.allowed) {
      return json(429, { error: 'RATE_LIMITED' }, { 'Retry-After': String(decision.retryAfterSeconds ?? 60) });
    }
    await rt.feedback.insert({
      subjectId: body.subjectId,
      question: body.question,
      answer: { text: body.answer, citations: body.citations },
      note: body.note || undefined,
      requestId: body.requestId,
    });
    logEvent('info', 'feedback.received', { requestId: body.requestId, subjectId: body.subjectId });
  } catch (err) {
    logEvent('warn', 'feedback.failed', { requestId: body.requestId, error: safeErrorMessage(err) });
    return json(503, { error: 'UNAVAILABLE' });
  }

  return json(201, { ok: true });
}
