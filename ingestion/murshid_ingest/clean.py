"""Text cleaning for extracted textbook pages (preserves dates, numbers, and [غير واضح])."""

from __future__ import annotations

import json
import re
from collections import Counter
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path

from .books import BookSpec
from .config import CLEAN_DIR
from .extract import ExtractedPage, detect_printed_page, load_extracted_pages
from .normalize_ar import normalize_arabic
from .ocr import IMAGE_MARKER, MAP_MARKER, UNCLEAR_MARKER

_CONTROL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\ufeff\u00ad]")
_STANDALONE_MEDIA_RE = re.compile(r"^\s*(?:\[صورة\]|\[خريطة\])\s*$")
_INLINE_MEDIA_RE = re.compile(r"\s*(?:\[صورة\]|\[خريطة\])\s*")
_RUNNING_FOOTER_RE = re.compile(
    r"^.*(?:التاريخ\s+للصف\s+الثالث|الصف\s+الثالث\s+الثانوي).*$"
)
_STANDALONE_PAGE_NUM_RE = re.compile(
    r"^[\s\[\(\|«»\-–—]*[0-9\u0660-\u0669\u06F0-\u06F9]{1,3}[\s\]\)\|«»\-–—]*$"
)
_LIST_ITEM_START_RE = re.compile(
    r"^\s*(?:[0-9\u0660-\u0669]+[\.\-\)]|[أابجدهوزحطيكلمنسعفصقرشتثخذضظغ][\.\-\)]|[-•*])\s+"
)
_HEADING_LIKE_RE = re.compile(
    r"^\s*(?:الوحدة|الباب|الفصل|المحور|الدرس|أسئلة|الأسئلة|تمارين|تمرين|تدريب|تدريبات|نشاط|مثال|تعريف)\b"
)


@dataclass
class CleanedPage:
    pdf_page: int
    printed_page: str | None
    source: str
    ocr_model: str | None
    clean_text: str
    unclear_count: int
    raw_chars: int
    clean_chars: int


def clean_output_dir(book: BookSpec) -> Path:
    return CLEAN_DIR / book.subject_id / book.slug


def _detect_repeated_edge_lines(pages: list[ExtractedPage]) -> set[str]:
    """Identify repeated header/footer lines across pages (normalized without digits)."""
    if len(pages) < 5:
        return set()

    counts: Counter[str] = Counter()
    for page in pages:
        lines = [ln.strip() for ln in page.raw_text.splitlines() if ln.strip()]
        edge_lines = lines[:2] + lines[-2:]
        seen_in_page: set[str] = set()
        for ln in edge_lines:
            stripped = _INLINE_MEDIA_RE.sub(" ", ln).strip()
            no_nums = re.sub(r"[0-9\u0660-\u0669\u06F0-\u06F9\[\]\(\)\|]+", "", stripped)
            norm = normalize_arabic(no_nums)
            if norm and len(norm) >= 4:
                seen_in_page.add(norm)
        for norm in seen_in_page:
            counts[norm] += 1

    threshold = max(3, int(len(pages) * 0.3))
    return {norm for norm, cnt in counts.items() if cnt >= threshold}


def _is_header_or_footer(line: str, repeated_edges: set[str], printed_page: str | None) -> bool:
    stripped = _INLINE_MEDIA_RE.sub(" ", line).strip()
    if not stripped:
        return True
    if _RUNNING_FOOTER_RE.match(stripped):
        return True
    if _STANDALONE_PAGE_NUM_RE.match(stripped):
        return True
    if repeated_edges:
        no_nums = re.sub(r"[0-9\u0660-\u0669\u06F0-\u06F9\[\]\(\)\|]+", "", stripped)
        if normalize_arabic(no_nums) in repeated_edges:
            return True
    if printed_page and stripped == printed_page:
        return True
    return False


def _is_block_boundary_line(line: str) -> bool:
    stripped = line.strip()
    if not stripped:
        return True
    if _LIST_ITEM_START_RE.match(stripped):
        return True
    if _HEADING_LIKE_RE.match(stripped):
        return True
    if len(stripped.split()) <= 10 and stripped.endswith(":"):
        return True
    return False


def clean_page_text(
    raw_text: str,
    printed_page: str | None = None,
    repeated_edges: set[str] | None = None,
) -> str:
    """Clean a single page's extracted text without altering wording, dates, or numbers."""
    text = raw_text.replace("\r\n", "\n").replace("\r", "\n")
    text = _CONTROL_CHARS_RE.sub("", text)

    lines = text.split("\n")
    non_empty_indices = [i for i, ln in enumerate(lines) if ln.strip()]
    top_edge_indices = set(non_empty_indices[:2])
    bottom_edge_indices = set(non_empty_indices[-2:])
    edge_indices = top_edge_indices | bottom_edge_indices

    filtered_lines: list[str] = []
    edges = repeated_edges or set()

    for idx, ln in enumerate(lines):
        stripped = ln.strip()
        if _STANDALONE_MEDIA_RE.match(stripped):
            continue
        if idx in edge_indices and _is_header_or_footer(stripped, edges, printed_page):
            continue
        cleaned_ln = _INLINE_MEDIA_RE.sub(" ", stripped)
        cleaned_ln = re.sub(r"[ \t]+", " ", cleaned_ln).strip()
        if not cleaned_ln and stripped:
            continue
        filtered_lines.append(cleaned_ln)

    # Reconstruct paragraphs by joining wrapped lines inside a paragraph
    paragraphs: list[str] = []
    current_para_lines: list[str] = []

    def flush_para() -> None:
        if not current_para_lines:
            return
        joined = current_para_lines[0]
        for nxt in current_para_lines[1:]:
            if re.search(r"[A-Za-z]-$", joined) and re.match(r"^[A-Za-z]", nxt):
                joined = joined[:-1] + nxt
            else:
                joined = joined + " " + nxt
        paragraphs.append(re.sub(r"[ \t]+", " ", joined).strip())
        current_para_lines.clear()

    for ln in filtered_lines:
        if not ln:
            flush_para()
            continue
        if (
            current_para_lines
            and _LIST_ITEM_START_RE.match(current_para_lines[0])
            and not _LIST_ITEM_START_RE.match(ln)
            and not _HEADING_LIKE_RE.match(ln)
        ):
            # Keep wrapped continuation lines of a list item joined to the item
            current_para_lines.append(ln)
            continue
        if _is_block_boundary_line(ln):
            flush_para()
            current_para_lines.append(ln)
            if len(ln.split()) <= 10 and (ln.endswith(":") or _HEADING_LIKE_RE.match(ln)):
                flush_para()
            continue
        current_para_lines.append(ln)

    flush_para()

    result = "\n\n".join(p for p in paragraphs if p)
    result = re.sub(r"\n{3,}", "\n\n", result).strip()
    return result


def clean_book(book: BookSpec, page_spec: str | None = None) -> list[CleanedPage]:
    """Clean all extracted pages for a book and write outputs under data/clean/."""
    manifest, extracted_pages = load_extracted_pages(book, page_spec=page_spec)
    repeated_edges = _detect_repeated_edge_lines(extracted_pages)

    out_dir = clean_output_dir(book)
    pages_dir = out_dir / "pages"
    pages_dir.mkdir(parents=True, exist_ok=True)

    cleaned_pages: list[CleanedPage] = []
    for page in extracted_pages:
        printed_page = page.printed_page
        if not printed_page:
            printed_page, _ = detect_printed_page(page.raw_text)
        cleaned = clean_page_text(
            page.raw_text,
            printed_page=printed_page,
            repeated_edges=repeated_edges,
        )
        record = CleanedPage(
            pdf_page=page.pdf_page,
            printed_page=printed_page,
            source=page.source,
            ocr_model=page.ocr_model,
            clean_text=cleaned,
            unclear_count=cleaned.count(UNCLEAR_MARKER),
            raw_chars=len(page.raw_text),
            clean_chars=len(cleaned),
        )
        page_path = pages_dir / f"page_{page.pdf_page:03d}.json"
        page_path.write_text(
            json.dumps(asdict(record), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        cleaned_pages.append(record)

    clean_manifest = {
        "subject_id": book.subject_id,
        "book_id": book.book_id,
        "book_title": book.title,
        "book_slug": book.slug,
        "ocr_model": manifest.get("ocr_model"),
        "page_spec": page_spec or manifest.get("page_spec"),
        "pages": [p.pdf_page for p in cleaned_pages],
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(clean_manifest, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return cleaned_pages


def load_cleaned_pages(book: BookSpec, page_spec: str | None = None) -> tuple[dict, list[CleanedPage]]:
    out_dir = clean_output_dir(book)
    manifest_path = out_dir / "manifest.json"
    if not manifest_path.is_file():
        raise FileNotFoundError(
            f"No cleaned manifest found at {manifest_path}. Run `clean` first."
        )
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    pages_dir = out_dir / "pages"
    page_nums = [int(p) for p in manifest.get("pages", [])]
    if page_spec:
        from .extract import parse_page_range
        max_p = max(page_nums) if page_nums else 0
        wanted = set(parse_page_range(page_spec, max_p))
        page_nums = [p for p in page_nums if p in wanted]

    pages: list[CleanedPage] = []
    for p in page_nums:
        data = json.loads((pages_dir / f"page_{p:03d}.json").read_text(encoding="utf-8"))
        pages.append(CleanedPage(**data))
    return manifest, pages
