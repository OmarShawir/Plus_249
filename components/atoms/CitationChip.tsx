"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { BookOpen, ExternalLink } from "lucide-react";
import type { Citation } from "@/lib/ai/types";

const BRAND = "#007EA7";

/** Same URL derivation as ViewButton (components/atoms/DownloadButton.tsx). */
function drivePreviewUrl(driveId: string): string {
  return driveId.startsWith("http")
    ? driveId
    : `https://drive.google.com/file/d/${driveId}/preview`;
}

export default function CitationChip({ citation }: { citation: Citation }) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const popoverRef = useRef<HTMLSpanElement>(null);
  const [shiftX, setShiftX] = useState(0);
  const popoverId = useId();

  // Keep the popover inside the viewport (chips near the edge on small screens).
  useLayoutEffect(() => {
    if (!open) {
      setShiftX(0);
      return;
    }
    const el = popoverRef.current;
    if (!el) return;
    const margin = 8;
    const rect = el.getBoundingClientRect();
    if (rect.left < margin) setShiftX(margin - rect.left);
    else if (rect.right > window.innerWidth - margin) setShiftX(window.innerWidth - margin - rect.right);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!wrapperRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const location = [citation.unit, citation.lesson].filter(Boolean).join(" — ");

  return (
    <span ref={wrapperRef} className="relative inline-block align-super">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label={`المرجع ${citation.marker}${citation.page ? `، صفحة ${citation.page}` : ""}`}
        className="mx-0.5 inline-flex min-w-[1.35rem] items-center justify-center rounded-md px-1 text-[0.7rem] font-bold leading-5 transition-colors focus:outline-none focus-visible:ring-2"
        style={{
          color: BRAND,
          backgroundColor: open ? BRAND + "30" : BRAND + "18",
        }}
      >
        {citation.marker}
      </button>
      {open && (
        <span
          ref={popoverRef}
          id={popoverId}
          role="dialog"
          aria-label={`تفاصيل المرجع ${citation.marker}`}
          className="absolute bottom-full right-0 z-20 mb-2 block w-64 max-w-[80vw] rounded-xl border p-3 text-right text-xs leading-relaxed shadow-lg animate-fade-in"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border)",
            color: "var(--text-primary)",
            transform: shiftX ? `translateX(${shiftX}px)` : undefined,
          }}
        >
          <span className="flex items-center gap-1.5 font-semibold">
            <BookOpen size={13} style={{ color: BRAND }} aria-hidden />
            {citation.bookTitle || "الكتاب المدرسي"}
          </span>
          {location && (
            <span className="mt-1 block" style={{ color: "var(--text-secondary)" }}>
              {location}
            </span>
          )}
          {citation.page && (
            <span className="mt-1 block" style={{ color: "var(--text-secondary)" }}>
              صفحة {citation.page}
            </span>
          )}
          {citation.driveId && (
            <a
              href={drivePreviewUrl(citation.driveId)}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-flex items-center gap-1 rounded-lg px-2 py-1 font-semibold transition-opacity hover:opacity-80"
              style={{ color: BRAND, backgroundColor: BRAND + "12" }}
            >
              <ExternalLink size={12} aria-hidden />
              فتح الكتاب{citation.page ? ` (ص ${citation.page})` : ""}
            </a>
          )}
        </span>
      )}
    </span>
  );
}
