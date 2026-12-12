"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Flag,
  Loader2,
  SendHorizontal,
  Sparkles,
  Square,
} from "lucide-react";
import CitationChip from "@/components/atoms/CitationChip";
import MurshidPrivacyNote from "@/components/atoms/MurshidPrivacyNote";
import { toBlocks, type InlinePart } from "@/lib/ai/answer-format";
import {
  MURSHID_DEVICE_ID_KEY,
  MURSHID_DISCLAIMER,
  MURSHID_EXAMPLE_QUESTIONS,
  MURSHID_MAX_EXCHANGES,
  MURSHID_MAX_QUESTION_CHARS,
} from "@/lib/ai/client-constants";
import type { Citation } from "@/lib/ai/types";

const BRAND = "#007EA7";

type Status = "streaming" | "done" | "refused" | "error";
type FeedbackState = "idle" | "open" | "sending" | "sent" | "failed";

interface Exchange {
  id: number;
  question: string;
  answer: string;
  citations: Citation[];
  status: Status;
  errorMessage?: string;
  noCitation?: boolean;
  cached?: boolean;
  feedback: FeedbackState;
  /** X-Request-Id of the answer, sent with feedback so it can be traced. */
  requestId?: string;
}

type StreamEvent =
  | { t: "delta"; v: string }
  | { t: "done"; refused: boolean; citations: Citation[]; cached: boolean; noCitation?: boolean }
  | { t: "error"; code: string; retryAfter?: number };

function getDeviceId(): string {
  const fallback = () =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `dev-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
  try {
    const existing = window.localStorage.getItem(MURSHID_DEVICE_ID_KEY);
    if (existing && /^[A-Za-z0-9-]{8,64}$/.test(existing)) return existing;
    const created = fallback();
    window.localStorage.setItem(MURSHID_DEVICE_ID_KEY, created);
    return created;
  } catch {
    // Storage can be blocked (private mode); use a per-session id instead.
    return fallback();
  }
}

function formatRetry(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} ثانية`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} دقيقة`;
  return `${Math.round(minutes / 60)} ساعة`;
}

function errorText(code: string, retryAfter?: number): string {
  switch (code) {
    case "RATE_LIMITED":
      return retryAfter
        ? `وصلت إلى الحد المسموح من الأسئلة. حاول مرة أخرى بعد ${formatRetry(retryAfter)}.`
        : "وصلت إلى الحد المسموح من الأسئلة. حاول لاحقاً.";
    case "BUSY":
      return retryAfter && retryAfter < 3600
        ? `المرشد مشغول حالياً بسبب كثرة الطلبات. حاول مرة أخرى بعد ${formatRetry(retryAfter)}.`
        : "المرشد غير متاح مؤقتاً بسبب كثرة الطلبات. حاول لاحقاً، وباقي الموقع يعمل كالمعتاد.";
    case "TIMEOUT":
      return "استغرق الرد وقتاً أطول من المتوقع. حاول مرة أخرى.";
    case "NETWORK":
      return "تعذّر الاتصال. تحقق من الإنترنت وحاول مرة أخرى.";
    case "INVALID_INPUT":
      return "لم نتمكن من قراءة السؤال. أعد صياغته وحاول مرة أخرى.";
    default:
      return "المرشد غير متاح مؤقتاً. حاول بعد قليل، وباقي الموقع يعمل كالمعتاد.";
  }
}

function InlineParts({
  parts,
  citations,
}: {
  parts: InlinePart[];
  citations: Map<number, Citation>;
}) {
  return (
    <>
      {parts.map((part, i) => {
        if (part.type === "text") return <span key={i}>{part.text}</span>;
        const citation = citations.get(part.marker);
        return citation ? <CitationChip key={i} citation={citation} /> : null;
      })}
    </>
  );
}

function AnswerBody({ exchange }: { exchange: Exchange }) {
  const citationMap = useMemo(
    () => new Map(exchange.citations.map((c) => [c.marker, c])),
    [exchange.citations],
  );
  const blocks = useMemo(
    () => toBlocks(exchange.answer, new Set(citationMap.keys())),
    [exchange.answer, citationMap],
  );

  return (
    <div className="space-y-2 text-sm leading-7" style={{ color: "var(--text-primary)" }}>
      {blocks.map((block, i) =>
        block.type === "paragraph" ? (
          <p key={i}>
            <InlineParts parts={block.parts} citations={citationMap} />
          </p>
        ) : block.ordered ? (
          <ol key={i} className="list-decimal space-y-1 pr-5">
            {block.items.map((item, j) => (
              <li key={j}>
                <InlineParts parts={item} citations={citationMap} />
              </li>
            ))}
          </ol>
        ) : (
          <ul key={i} className="list-disc space-y-1 pr-5">
            {block.items.map((item, j) => (
              <li key={j}>
                <InlineParts parts={item} citations={citationMap} />
              </li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}

export default function ChatPanel({
  subjectId,
  subjectTitle,
}: {
  subjectId: string;
  subjectTitle: string;
}) {
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [question, setQuestion] = useState("");
  const [streaming, setStreaming] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const nextIdRef = useRef(1);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const examples = MURSHID_EXAMPLE_QUESTIONS[subjectId] ?? [];

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [exchanges]);

  const update = useCallback((id: number, patch: Partial<Exchange> | ((e: Exchange) => Partial<Exchange>)) => {
    setExchanges((list) =>
      list.map((e) => (e.id === id ? { ...e, ...(typeof patch === "function" ? patch(e) : patch) } : e)),
    );
  }, []);

  const ask = useCallback(
    async (rawQuestion: string) => {
      const q = rawQuestion.trim();
      if (q.length < 3 || streaming) return;

      const id = nextIdRef.current++;
      setExchanges((list) =>
        [
          ...list,
          { id, question: q, answer: "", citations: [], status: "streaming" as Status, feedback: "idle" as FeedbackState },
        ].slice(-MURSHID_MAX_EXCHANGES),
      );
      setQuestion("");
      setStreaming(true);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const res = await fetch("/api/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subjectId, question: q, deviceId: getDeviceId() }),
          signal: controller.signal,
        });

        const requestId = res.headers.get("X-Request-Id") ?? undefined;
        if (requestId) update(id, { requestId });

        if (!res.ok || !res.body) {
          let code = "UNAVAILABLE";
          try {
            code = ((await res.json()) as { error?: string }).error ?? code;
          } catch {
            /* non-JSON error body */
          }
          const retry = Number(res.headers.get("Retry-After")) || undefined;
          update(id, { status: "error", errorMessage: errorText(code, retry) });
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let finished = false;

        const handle = (event: StreamEvent) => {
          if (event.t === "delta") {
            update(id, (e) => ({ answer: e.answer + event.v }));
          } else if (event.t === "done") {
            finished = true;
            update(id, {
              status: event.refused ? "refused" : "done",
              citations: event.citations ?? [],
              noCitation: event.noCitation,
              cached: event.cached,
            });
          } else if (event.t === "error") {
            finished = true;
            update(id, { status: "error", errorMessage: errorText(event.code, event.retryAfter) });
          }
        };

        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let newline: number;
          while ((newline = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            if (!line) continue;
            try {
              handle(JSON.parse(line) as StreamEvent);
            } catch {
              /* ignore a malformed line */
            }
          }
        }
        if (buffer.trim()) {
          try {
            handle(JSON.parse(buffer) as StreamEvent);
          } catch {
            /* ignore */
          }
        }
        if (!finished) {
          update(id, { status: "error", errorMessage: errorText("NETWORK") });
        }
      } catch (err) {
        if (controller.signal.aborted) {
          update(id, (e) => ({
            status: e.answer ? "done" : "error",
            errorMessage: e.answer ? undefined : "تم إيقاف الإجابة.",
          }));
        } else {
          update(id, { status: "error", errorMessage: errorText("NETWORK") });
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setStreaming(false);
        textareaRef.current?.focus();
      }
    },
    [streaming, subjectId, update],
  );

  const sendFeedback = useCallback(
    async (exchange: Exchange, note: string) => {
      update(exchange.id, { feedback: "sending" });
      try {
        const res = await fetch("/api/feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            subjectId,
            question: exchange.question,
            answer: exchange.answer,
            citations: exchange.citations,
            note: note.trim() || undefined,
            deviceId: getDeviceId(),
            requestId: exchange.requestId,
          }),
        });
        update(exchange.id, { feedback: res.ok ? "sent" : "failed" });
      } catch {
        update(exchange.id, { feedback: "failed" });
      }
    },
    [subjectId, update],
  );

  return (
    <section
      aria-label={`مرشد مادة ${subjectTitle}`}
      className="rounded-2xl border"
      style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border)" }}
    >
      <div className="space-y-5 p-4 sm:p-5" aria-live="polite" aria-busy={streaming}>
        {exchanges.length === 0 ? (
          <div className="py-4 text-center">
            <div
              className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl"
              style={{ backgroundColor: BRAND + "15", color: BRAND }}
            >
              <Sparkles size={20} aria-hidden />
            </div>
            <p className="font-semibold" style={{ color: "var(--text-primary)" }}>
              اسأل مرشد عن أي درس في كتاب {subjectTitle}
            </p>
            <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
              الإجابة من الكتاب المقرر مع رقم الصفحة
            </p>
            {examples.length > 0 && (
              <div className="mt-4 flex flex-col gap-2 sm:items-center">
                {examples.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => ask(ex)}
                    className="rounded-xl border px-3 py-2 text-sm transition-colors hover:border-current focus:outline-none focus-visible:ring-2"
                    style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
                  >
                    {ex}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          exchanges.map((ex) => (
            <ExchangeView key={ex.id} exchange={ex} onFeedback={sendFeedback} onOpenFeedback={() => update(ex.id, { feedback: "open" })} />
          ))
        )}
        <div ref={endRef} />
      </div>

      <form
        className="border-t p-3 sm:p-4"
        style={{ borderColor: "var(--border)" }}
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
      >
        <label htmlFor="murshid-question" className="sr-only">
          سؤالك
        </label>
        <div className="flex items-end gap-2">
          <textarea
            id="murshid-question"
            ref={textareaRef}
            value={question}
            onChange={(e) => setQuestion(e.target.value.slice(0, MURSHID_MAX_QUESTION_CHARS))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void ask(question);
              }
            }}
            maxLength={MURSHID_MAX_QUESTION_CHARS}
            rows={2}
            disabled={streaming}
            placeholder="اكتب سؤالك هنا…"
            className="min-h-[3rem] flex-1 resize-none rounded-xl border px-3 py-2 text-sm leading-6 focus:outline-none focus-visible:ring-2 disabled:opacity-60"
            style={{
              backgroundColor: "var(--bg-secondary)",
              borderColor: "var(--border)",
              color: "var(--text-primary)",
            }}
          />
          {streaming ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              aria-label="إيقاف الإجابة"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition-opacity hover:opacity-80"
              style={{ borderColor: BRAND + "60", color: BRAND }}
            >
              <Square size={16} aria-hidden />
            </button>
          ) : (
            <button
              type="submit"
              disabled={question.trim().length < 3}
              aria-label="إرسال السؤال"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white transition-opacity hover:opacity-90 disabled:opacity-40"
              style={{ backgroundColor: BRAND }}
            >
              <SendHorizontal size={17} className="rotate-180" aria-hidden />
            </button>
          )}
        </div>
        <div className="mt-2 flex items-start justify-between gap-2 text-[0.7rem]" style={{ color: "var(--text-muted)" }}>
          <div className="min-w-0 flex-1">
            <span>{MURSHID_DISCLAIMER}</span>{" "}
            <MurshidPrivacyNote />
          </div>
          <span aria-hidden className="shrink-0">
            {question.length}/{MURSHID_MAX_QUESTION_CHARS}
          </span>
        </div>
      </form>
    </section>
  );
}

function ExchangeView({
  exchange,
  onFeedback,
  onOpenFeedback,
}: {
  exchange: Exchange;
  onFeedback: (exchange: Exchange, note: string) => void;
  onOpenFeedback: () => void;
}) {
  const [note, setNote] = useState("");

  return (
    <article className="space-y-2">
      <div className="flex justify-start">
        <p
          className="max-w-[90%] whitespace-pre-wrap rounded-2xl rounded-tr-sm px-3.5 py-2 text-sm"
          style={{ backgroundColor: BRAND, color: "#fff" }}
        >
          {exchange.question}
        </p>
      </div>

      <div
        className="rounded-2xl rounded-tl-sm border px-3.5 py-3"
        style={{
          borderColor: exchange.status === "refused" ? "#d97706" + "55" : "var(--border)",
          backgroundColor: exchange.status === "refused" ? "#d97706" + "12" : "var(--bg-secondary)",
        }}
      >
        {exchange.status === "error" ? (
          <p className="flex items-start gap-2 text-sm" style={{ color: "#dc2626" }} role="alert">
            <AlertTriangle size={16} className="mt-1 shrink-0" aria-hidden />
            {exchange.errorMessage}
          </p>
        ) : exchange.status === "streaming" && !exchange.answer ? (
          <p className="flex items-center gap-2 text-sm" style={{ color: "var(--text-muted)" }}>
            <Loader2 size={15} className="animate-spin" aria-hidden />
            يبحث مرشد في الكتاب…
          </p>
        ) : exchange.status === "refused" ? (
          <div className="text-sm leading-7" style={{ color: "var(--text-primary)" }}>
            <p>{exchange.answer || "هذه المعلومة غير واردة في الكتاب المقرر."}</p>
            <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
              جرّب صياغة أخرى أو اسأل عن درس محدد من الكتاب.
            </p>
          </div>
        ) : (
          <>
            <AnswerBody exchange={exchange} />
            {exchange.status === "done" && exchange.noCitation && (
              <p className="mt-2 text-xs" style={{ color: "var(--text-muted)" }}>
                لم يُحدَّد مرجع لهذه الإجابة.
              </p>
            )}
          </>
        )}

        {exchange.status === "done" && exchange.answer && (
          <div className="mt-3 border-t pt-2" style={{ borderColor: "var(--border)" }}>
            {exchange.feedback === "idle" && (
              <button
                type="button"
                onClick={onOpenFeedback}
                className="inline-flex items-center gap-1 text-xs transition-opacity hover:opacity-80"
                style={{ color: "var(--text-muted)" }}
              >
                <Flag size={12} aria-hidden />
                الإجابة غير صحيحة
              </button>
            )}
            {(exchange.feedback === "open" || exchange.feedback === "sending" || exchange.feedback === "failed") && (
              <form
                className="flex flex-col gap-2 sm:flex-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  onFeedback(exchange, note);
                }}
              >
                <label htmlFor={`fb-${exchange.id}`} className="sr-only">
                  ملاحظة (اختياري)
                </label>
                <input
                  id={`fb-${exchange.id}`}
                  value={note}
                  onChange={(e) => setNote(e.target.value.slice(0, 500))}
                  placeholder="ما الخطأ؟ (اختياري)"
                  className="flex-1 rounded-lg border px-2 py-1.5 text-xs focus:outline-none focus-visible:ring-2"
                  style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border)", color: "var(--text-primary)" }}
                />
                <button
                  type="submit"
                  disabled={exchange.feedback === "sending"}
                  className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                  style={{ backgroundColor: BRAND }}
                >
                  {exchange.feedback === "sending" ? "جارٍ الإرسال…" : "إرسال"}
                </button>
                {exchange.feedback === "failed" && (
                  <span className="self-center text-xs" style={{ color: "#dc2626" }} role="alert">
                    تعذّر الإرسال، حاول مرة أخرى.
                  </span>
                )}
              </form>
            )}
            {exchange.feedback === "sent" && (
              <p className="inline-flex items-center gap-1 text-xs" style={{ color: "#16a34a" }}>
                <Check size={12} aria-hidden />
                شكراً، وصلتنا ملاحظتك.
              </p>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
