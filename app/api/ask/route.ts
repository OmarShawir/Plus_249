import { z } from 'zod';
import { AskError, startAsk, type AskDeps, type AskEvent } from '@/lib/ai/ask.service';
import { getMurshidConfig, isMurshidEnabled, type MurshidConfig } from '@/lib/ai/config';
import { extractClientIp } from '@/lib/ai/rate-limit';
import { createAskDeps } from '@/lib/ai/runtime';
import { isMurshidSubject } from '@/lib/ai/subjects';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BASE_HEADERS = { 'Cache-Control': 'no-store' } as const;

function jsonError(status: number, code: string, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify({ error: code }), {
    status,
    headers: { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

let cached: { config: MurshidConfig; deps: AskDeps } | null = null;

/** Build config + adapters once per server instance. Throws on invalid config. */
function getRuntime() {
  if (!cached) {
    const config = getMurshidConfig();
    cached = { config, deps: createAskDeps(config) };
  }
  return cached;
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
  if (!isMurshidEnabled()) {
    return jsonError(503, 'DISABLED');
  }

  let rt: ReturnType<typeof getRuntime>;
  try {
    rt = getRuntime();
  } catch (err) {
    // Config errors never include secret values (see lib/ai/config.ts).
    console.error(`[murshid] ${err instanceof Error ? err.message : 'invalid configuration'}`);
    return jsonError(503, 'UNAVAILABLE');
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return jsonError(400, 'INVALID_INPUT');
  }
  const parsed = buildBodySchema(rt.config.rateLimit.maxQuestionChars).safeParse(raw);
  if (!parsed.success || !isMurshidSubject(parsed.data.subjectId)) {
    return jsonError(400, 'INVALID_INPUT');
  }

  let events: AsyncIterable<AskEvent>;
  try {
    events = await startAsk(
      {
        subjectId: parsed.data.subjectId,
        question: parsed.data.question,
        deviceId: parsed.data.deviceId,
        ip: extractClientIp(request.headers),
        signal: request.signal,
      },
      rt.deps
    );
  } catch (err) {
    if (err instanceof AskError) {
      if (err.code === 'RATE_LIMITED') {
        return jsonError(429, err.code, { 'Retry-After': String(err.retryAfterSeconds ?? 60) });
      }
      console.warn(`[murshid] ask failed before streaming (${err.code}): ${err.message}`);
      return jsonError(err.code === 'INVALID_INPUT' ? 400 : 503, err.code);
    }
    console.error(`[murshid] unexpected error: ${err instanceof Error ? err.message : 'unknown'}`);
    return jsonError(503, 'UNAVAILABLE');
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
        console.error(`[murshid] stream error: ${err instanceof Error ? err.message : 'unknown'}`);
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
    },
  });
}
