import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AskError, startAsk, type AskEvent } from '@/lib/ai/ask.service';
import { isMurshidEnabled } from '@/lib/ai/config';
import { logEvent, safeErrorMessage } from '@/lib/ai/log';
import { extractClientIp } from '@/lib/ai/rate-limit';
import { getRuntime, type MurshidRuntime } from '@/lib/ai/runtime';
import { isMurshidSubject } from '@/lib/ai/subjects';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BASE_HEADERS = { 'Cache-Control': 'no-store' } as const;

function jsonError(
  status: number,
  code: string,
  requestId: string,
  extraHeaders: Record<string, string> = {}
) {
  return new Response(JSON.stringify({ error: code }), {
    status,
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'X-Request-Id': requestId,
      ...extraHeaders,
    },
  });
}

function buildBodySchema(maxQuestionChars: number) {
  return z.object({
    subjectId: z.string().trim().min(1).max(64),
    question: z.string().trim().min(3).max(maxQuestionChars),
    deviceId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{8,64}$/),
  });
}

export async function POST(request: Request): Promise<Response> {
  const requestId = randomUUID();
  if (!isMurshidEnabled()) {
    return jsonError(503, 'DISABLED', requestId);
  }

  let rt: MurshidRuntime;
  try {
    rt = getRuntime();
  } catch (err) {
    // Config errors never include secret values (see lib/ai/config.ts).
    logEvent('error', 'config.invalid', { requestId, error: safeErrorMessage(err) });
    return jsonError(503, 'UNAVAILABLE', requestId);
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return jsonError(400, 'INVALID_INPUT', requestId);
  }
  const parsed = buildBodySchema(rt.config.rateLimit.maxQuestionChars).safeParse(raw);
  if (!parsed.success || !isMurshidSubject(parsed.data.subjectId)) {
    return jsonError(400, 'INVALID_INPUT', requestId);
  }

  let events: AsyncIterable<AskEvent>;
  try {
    events = await startAsk(
      {
        subjectId: parsed.data.subjectId,
        question: parsed.data.question,
        deviceId: parsed.data.deviceId,
        ip: extractClientIp(request.headers),
        requestId,
        signal: request.signal,
      },
      rt.deps
    );
  } catch (err) {
    if (err instanceof AskError) {
      if (err.code === 'RATE_LIMITED') {
        return jsonError(429, err.code, requestId, { 'Retry-After': String(err.retryAfterSeconds ?? 60) });
      }
      logEvent('warn', 'ask.failed_early', { requestId, errorCode: err.code, error: safeErrorMessage(err) });
      if (err.code === 'BUSY') {
        return jsonError(503, err.code, requestId, { 'Retry-After': String(err.retryAfterSeconds ?? 30) });
      }
      return jsonError(err.code === 'INVALID_INPUT' ? 400 : 503, err.code, requestId);
    }
    logEvent('error', 'ask.unexpected', { requestId, error: safeErrorMessage(err) });
    return jsonError(503, 'UNAVAILABLE', requestId);
  }

  const encoder = new TextEncoder();
  const iterator = events[Symbol.asyncIterator]();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await iterator.next();
        if (done) {
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
      } catch (err) {
        logEvent('error', 'ask.stream_error', { requestId, error: safeErrorMessage(err) });
        controller.enqueue(encoder.encode(`${JSON.stringify({ t: 'error', code: 'UNAVAILABLE' })}\n`));
        controller.close();
      }
    },
    async cancel() {
      await iterator.return?.();
    },
  });

  return new Response(body, {
    status: 200,
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'X-Accel-Buffering': 'no',
      'X-Request-Id': requestId,
    },
  });
}
