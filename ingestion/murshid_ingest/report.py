"""Quality report generator for extracted pages and chunked textbook content."""

from __future__ import annotations

import random
import re
import statistics
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from .books import BookSpec
from .chunk import TextChunk, load_chunks
from .config import REPORTS_DIR
from .extract import ExtractedPage, load_extracted_pages
from .ocr import UNCLEAR_MARKER

_ARABIC_MONTHS = (
    r"يناير|فبراير|مارس|أبريل|ابريل|مايو|يونيو|يوليو|أغسطس|اغسطس|"
    r"سبتمبر|أكتوبر|اكتوبر|نوفمبر|ديسمبر|"
    r"محرم|صفر|ربيع\s+الأول|ربيع\s+الثاني|ربيع\s+الآخر|"
    r"جمادى\s+الأولى|جمادى\s+الآخرة|رجب|شعبان|رمضان|شوال|ذو\s+القعدة|ذو\s+الحجة"
)

_DATE_OR_YEAR_RE = re.compile(
    rf"(?:"
    rf"(?:[0-9\u0660-\u0669]{{1,2}}\s*[/\-]\s*)?(?:{_ARABIC_MONTHS})(?:\s+[0-9\u0660-\u0669]{{2,4}}\s*[مـهـ]*)?"
    rf"|"
    rf"(?:[12][0-9]{{3}}|[١٢][٠-٩]{{3}})\s*[مـهـ]?"
    rf"|"
    rf"[0-9\u0660-\u0669]{{1,2}}\s+من\s+(?:{_ARABIC_MONTHS})"
    rf")"
)
_NUMBER_TOKEN_RE = re.compile(r"[0-9\u0660-\u0669\u06F0-\u06F9]+(?:[.,/][0-9\u0660-\u0669\u06F0-\u06F9]+)*")
_ALLOWED_CHAR_RE = re.compile(
    r"[\u0600-\u06FF\u0750-\u077FA-Za-z0-9\s.,،؛:؟!()\[\]{}«»\"'\-–—/+*=×÷±≤≥≠→%°|_]"
)


@dataclass
class SuspiciousChunk:
    chunk: TextChunk
    reasons: list[str]


@dataclass
class NumericFlaggedChunk:
    chunk: TextChunk
    dates_found: list[str]
    numbers_found: list[str]
    snippets: list[str]


def _non_standard_char_ratio(text: str) -> float:
    if not text:
        return 0.0
    weird = sum(1 for ch in text if not _ALLOWED_CHAR_RE.match(ch))
    return weird / len(text)


def _has_unbalanced_brackets(text: str) -> bool:
    for open_ch, close_ch in (("(", ")"), ("[", "]"), ("«", "»")):
        if text.count(open_ch) != text.count(close_ch):
            return True
    return False


def find_suspicious_chunks(chunks: list[TextChunk]) -> list[SuspiciousChunk]:
    flagged: list[SuspiciousChunk] = []
    for ch in chunks:
        reasons: list[str] = []
        if ch.kind == "text" and ch.word_count < 100:
            reasons.append(f"very short text chunk ({ch.word_count} words < 100)")
        elif ch.kind != "text" and ch.word_count < 15:
            reasons.append(f"very short {ch.kind} chunk ({ch.word_count} words < 15)")

        if ch.word_count > 650:
            reasons.append(f"very long chunk ({ch.word_count} words > 650)")

        unclear_n = ch.content.count(UNCLEAR_MARKER)
        if unclear_n > 0:
            reasons.append(f"contains {unclear_n}x {UNCLEAR_MARKER}")

        weird_ratio = _non_standard_char_ratio(ch.content)
        if weird_ratio > 0.05:
            reasons.append(f"unusual characters ratio {weird_ratio:.1%}")

        if _has_unbalanced_brackets(ch.content):
            reasons.append("unbalanced parentheses/brackets")

        if reasons:
            flagged.append(SuspiciousChunk(chunk=ch, reasons=reasons))
    return flagged


def _extract_snippet(text: str, start: int, end: int, radius: int = 35) -> str:
    lo = max(0, start - radius)
    hi = min(len(text), end + radius)
    snippet = text[lo:hi].replace("\n", " ").strip()
    if lo > 0:
        snippet = "..." + snippet
    if hi < len(text):
        snippet = snippet + "..."
    return snippet


def find_date_number_chunks(chunks: list[TextChunk]) -> list[NumericFlaggedChunk]:
    flagged: list[NumericFlaggedChunk] = []
    for ch in chunks:
        dates = [m.group(0).strip() for m in _DATE_OR_YEAR_RE.finditer(ch.content)]
        nums = [m.group(0).strip() for m in _NUMBER_TOKEN_RE.finditer(ch.content)]
        if not dates and not nums:
            continue

        snippets: list[str] = []
        seen_spans: list[tuple[int, int]] = []
        for pattern in (_DATE_OR_YEAR_RE, _NUMBER_TOKEN_RE):
            for m in pattern.finditer(ch.content):
                if len(snippets) >= 4:
                    break
                if any(abs(m.start() - s) < 30 for s, _ in seen_spans):
                    continue
                seen_spans.append((m.start(), m.end()))
                snippets.append(_extract_snippet(ch.content, m.start(), m.end()))

        # Deduplicate while preserving order
        unique_dates = list(dict.fromkeys(dates))
        unique_nums = list(dict.fromkeys(nums))
        flagged.append(
            NumericFlaggedChunk(
                chunk=ch,
                dates_found=unique_dates,
                numbers_found=unique_nums,
                snippets=snippets,
            )
        )
    return flagged


def _page_ref_str(chunk: TextChunk) -> str:
    pdf_ref = (
        f"p.{chunk.pdf_page_start}"
        if chunk.pdf_page_start == chunk.pdf_page_end
        else f"pp.{chunk.pdf_page_start}-{chunk.pdf_page_end}"
    )
    printed_ref = f"printed {chunk.printed_page}" if chunk.printed_page else "printed N/A"
    return f"PDF {pdf_ref} ({printed_ref})"


def generate_report(
    book: BookSpec,
    page_spec: str | None = None,
    sample_size: int = 20,
    seed: int = 42,
) -> Path:
    """Generate markdown quality report under ingestion/data/reports/<book>-<ts>.md."""
    extract_manifest, extracted_pages = load_extracted_pages(book, page_spec=page_spec)
    chunk_manifest, chunks = load_chunks(book)

    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    report_path = REPORTS_DIR / f"{book.slug}-{ts}.md"

    ocr_models = sorted({p.ocr_model for p in extracted_pages if p.ocr_model})
    ocr_model_display = ", ".join(ocr_models) if ocr_models else (
        str(extract_manifest.get("ocr_model") or "none (native text)")
    )
    ocr_pages = [p for p in extracted_pages if p.source == "ocr"]
    native_pages = [p for p in extracted_pages if p.source == "native"]
    resumed_pages = [p for p in extracted_pages if p.from_cache]
    printed_detected = [p for p in extracted_pages if p.printed_page]
    printed_missing = [p for p in extracted_pages if not p.printed_page]

    total_unclear_pages = sum(p.unclear_count for p in extracted_pages)
    total_unclear_chunks = sum(c.content.count(UNCLEAR_MARKER) for c in chunks)
    total_images = sum(p.image_count for p in extracted_pages)
    total_maps = sum(p.map_count for p in extracted_pages)

    word_counts = [c.word_count for c in chunks]
    char_counts = [c.char_count for c in chunks]
    kind_counts = Counter(c.kind for c in chunks)

    suspicious = find_suspicious_chunks(chunks)
    numeric_flagged = find_date_number_chunks(chunks)

    rng = random.Random(seed)
    if len(chunks) <= sample_size:
        sample_chunks = list(chunks)
    else:
        sample_indices = sorted(rng.sample(range(len(chunks)), sample_size))
        sample_chunks = [chunks[i] for i in sample_indices]

    warnings: list[str] = []
    effective_spec = page_spec or chunk_manifest.get("page_spec") or extract_manifest.get("page_spec")
    total_pdf_pages = extract_manifest.get("total_pdf_pages")
    if total_pdf_pages and len(extracted_pages) < int(total_pdf_pages):
        warnings.append(
            f"Partial run: processed {len(extracted_pages)} of {total_pdf_pages} PDF pages (spec: `{effective_spec}`)."
        )
    if printed_missing:
        missing_list = ", ".join(str(p.pdf_page) for p in printed_missing)
        warnings.append(
            f"Printed page number was not detected on {len(printed_missing)} page(s): {missing_list}."
        )
    if total_unclear_pages > 0 or total_unclear_chunks > 0:
        warnings.append(
            f"Found `{UNCLEAR_MARKER}` markers: {total_unclear_pages} across extracted pages, {total_unclear_chunks} across chunks."
        )
    if suspicious:
        warnings.append(f"{len(suspicious)} chunk(s) flagged as suspicious; review below.")

    lines: list[str] = [
        f"# Ingestion Quality Report — `{book.slug}` ({book.title})",
        "",
        f"- **Generated (UTC):** {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')}",
        f"- **Subject:** `{book.subject_id}` ({book.subject_title})",
        f"- **Book:** `{book.book_id}` — {book.title}",
        f"- **PDF path:** `{extract_manifest.get('pdf_path')}`",
        f"- **Total PDF pages:** {total_pdf_pages}",
        f"- **Pages processed ({len(extracted_pages)}):** `{effective_spec}`",
        f"- **OCR model (`GEMINI_VISION_MODEL`):** `{ocr_model_display}`",
        f"- **Embeddings / Supabase load:** Not run (dry-run / pre-embedding check)",
        "",
        "## 1. Extraction & OCR Summary",
        "",
        f"- **Pages extracted:** {len(extracted_pages)}",
        f"- **OCR'd pages:** {len(ocr_pages)} | **Native text pages:** {len(native_pages)} | **Loaded from disk cache:** {len(resumed_pages)}",
        f"- **Printed page numbers detected:** {len(printed_detected)}/{len(extracted_pages)}",
        f"- **Total `{UNCLEAR_MARKER}` markers (extracted pages):** {total_unclear_pages}",
        f"- **Total `{UNCLEAR_MARKER}` markers (chunks):** {total_unclear_chunks}",
        f"- **Raw OCR media markers:** `[صورة]` = {total_images}, `[خريطة]` = {total_maps}",
        "",
    ]

    unclear_pages = [p for p in extracted_pages if p.unclear_count > 0]
    if unclear_pages:
        lines.append("### Pages with `[غير واضح]` markers")
        lines.append("")
        lines.append("| PDF Page | Printed Page | `[غير واضح]` count | OCR Model |")
        lines.append("|---:|---:|---:|:---|")
        for p in unclear_pages:
            lines.append(
                f"| {p.pdf_page} | {p.printed_page or '-'} | {p.unclear_count} | `{p.ocr_model or '-'}` |"
            )
        lines.append("")

    lines.extend(["## 2. Chunk Statistics", ""])
    if chunks:
        buckets = {
            "< 100 words": sum(1 for w in word_counts if w < 100),
            "100–299 words": sum(1 for w in word_counts if 100 <= w <= 299),
            "300–600 words (target)": sum(1 for w in word_counts if 300 <= w <= 600),
            "> 600 words": sum(1 for w in word_counts if w > 600),
        }
        lines.extend(
            [
                f"- **Total chunks:** {len(chunks)}",
                f"- **Word count:** min={min(word_counts)}, max={max(word_counts)}, "
                f"mean={statistics.mean(word_counts):.1f}, median={statistics.median(word_counts):.1f}",
                f"- **Char count:** min={min(char_counts)}, max={max(char_counts)}, "
                f"mean={statistics.mean(char_counts):.1f}, median={statistics.median(char_counts):.1f}",
                "",
                "### Word Length Distribution",
                "",
                "| Bucket | Chunks |",
                "|:---|---:|",
            ]
        )
        for label, cnt in buckets.items():
            lines.append(f"| {label} | {cnt} |")

        lines.extend(
            [
                "",
                "### `kind` Distribution",
                "",
                "| Kind | Chunks |",
                "|:---|---:|",
            ]
        )
        for k in ("text", "definition", "worked_example", "exercise"):
            lines.append(f"| `{k}` | {kind_counts.get(k, 0)} |")
        lines.append("")
    else:
        lines.extend(["- No chunks generated.", ""])

    lines.extend(["## 3. Warnings", ""])
    if warnings:
        for w in warnings:
            lines.append(f"- {w}")
    else:
        lines.append("- None.")
    lines.append("")

    lines.extend([f"## 4. Suspicious Chunks ({len(suspicious)})", ""])
    if suspicious:
        lines.append("| Chunk # | Pages | Kind | Words | Reasons | Preview |")
        lines.append("|---:|:---|:---|---:|:---|:---|")
        for item in suspicious:
            ch = item.chunk
            preview = ch.content.replace("\n", " ").replace("|", "\\|")[:100]
            reasons_str = "; ".join(item.reasons).replace("|", "\\|")
            lines.append(
                f"| {ch.chunk_index} | {_page_ref_str(ch)} | `{ch.kind}` | {ch.word_count} | {reasons_str} | {preview}... |"
            )
        lines.append("")
    else:
        lines.append("- None.")
        lines.append("")

    lines.extend(
        [
            f"## 5. Chunks Containing Dates or Numbers ({len(numeric_flagged)}/{len(chunks)} chunks flagged for verification)",
            "",
            "Verify the dates and numbers below against the original PDF pages:",
            "",
        ]
    )
    if numeric_flagged:
        lines.append("| Chunk # | Pages | Heading | Dates / Years | Numbers | Context Snippet |")
        lines.append("|---:|:---|:---|:---|:---|:---|")
        for item in numeric_flagged:
            ch = item.chunk
            dates_col = ", ".join(item.dates_found[:6]) if item.dates_found else "-"
            nums_col = ", ".join(item.numbers_found[:8]) if item.numbers_found else "-"
            if len(item.numbers_found) > 8:
                nums_col += f" (+{len(item.numbers_found) - 8})"
            snip_col = " / ".join(item.snippets[:2]).replace("|", "\\|")
            heading_col = (ch.heading_path or "-").replace("|", "\\|")
            lines.append(
                f"| {ch.chunk_index} | {_page_ref_str(ch)} | {heading_col} | "
                f"{dates_col.replace('|', '\\|')} | {nums_col.replace('|', '\\|')} | {snip_col} |"
            )
        lines.append("")
    else:
        lines.append("- None.")
        lines.append("")

    lines.extend(
        [
            f"## 6. Sample Chunks ({len(sample_chunks)} of {len(chunks)}, seed={seed})",
            "",
        ]
    )
    for ch in sample_chunks:
        has_num_or_date = any(item.chunk.chunk_index == ch.chunk_index for item in numeric_flagged)
        unclear_in_chunk = ch.content.count(UNCLEAR_MARKER)
        lines.extend(
            [
                f"### Chunk #{ch.chunk_index} — {_page_ref_str(ch)}",
                "",
                f"- **Kind:** `{ch.kind}` | **Words:** {ch.word_count} | **Chars:** {ch.char_count} | "
                f"**`[غير واضح]`:** {unclear_in_chunk} | **Dates/Numbers:** {'Yes' if has_num_or_date else 'No'}",
                f"- **Unit:** {ch.unit or '-'} | **Lesson:** {ch.lesson or '-'}",
                f"- **Heading Path:** {ch.heading_path or '-'}",
                "",
                "```text",
                ch.content,
                "```",
                "",
            ]
        )

    report_path.write_text("\n".join(lines), encoding="utf-8")
    return report_path
