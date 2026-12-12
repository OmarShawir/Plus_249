/**
 * Structured server logs (Phase 6, item 7): one JSON object per line, easy to filter
 * in the Vercel log viewer (e.g. `"event":"ask.complete"`).
 *
 * Privacy: never pass question text, answers, notes, IPs or device ids here.
 * Error messages go through `safeErrorMessage`, which strips row data that
 * Postgres can echo back ("Failing row contains ...") and caps the length.
 */

export type LogLevel = 'info' | 'warn' | 'error';

export type LogValue = string | number | boolean | null | undefined;
export type LogFields = Record<string, LogValue>;

const MAX_ERROR_CHARS = 300;

export function safeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : 'unknown error';
  const withoutRowData = raw.split(/Failing row contains|DETAIL:/)[0].trim();
  return withoutRowData.length > MAX_ERROR_CHARS
    ? `${withoutRowData.slice(0, MAX_ERROR_CHARS)}…`
    : withoutRowData;
}

/** Build the JSON line (exported for tests). Undefined fields are dropped. */
export function formatLogLine(level: LogLevel, event: string, fields: LogFields = {}, now = new Date()): string {
  const clean: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) clean[key] = value;
  }
  return JSON.stringify({ ts: now.toISOString(), level, svc: 'murshid', event, ...clean });
}

export function logEvent(level: LogLevel, event: string, fields: LogFields = {}): void {
  const line = formatLogLine(level, event, fields);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}
