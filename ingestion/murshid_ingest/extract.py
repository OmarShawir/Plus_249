"""PDF page extraction (native text layer with Gemini Vision OCR fallback)."""

from __future__ import annotations

import json
import re
import time
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path

from .books import BookSpec
from .config import TEXT_DIR, get_ocr_settings
from .ocr import (
    IMAGE_MARKER,
    MAP_MARKER,
    UNCLEAR_MARKER,
    OcrBlockedError,
    QuotaExhaustedError,
    create_gemini_client,
    transcribe_page_image,
)

_DIGIT_MAP = str.maketrans(
    {
        **{chr(0x0660 + i): str(i) for i in range(10)},
        **{chr(0x06F0 + i): str(i) for i in range(10)},
    }
)

_STANDALONE_PAGE_NUM_RE = re.compile(
    r"^[\s\[\(\|«»\-–—]*([0-9\u0660-\u0669\u06F0-\u06F9]{1,3})[\s\]\)\|«»\-–—]*$"
)
_FOOTER_WITH_NUM_RE = re.compile(
    r"(?:التاريخ|الصف\s+الثالث|صفحة|ص)\b.*?([0-9\u0660-\u0669\u06F0-\u06F9]{1,3})\s*[\]\)]?\s*$"
)
_FOOTER_NUM_FIRST_RE = re.compile(
    r"^\s*[\[\(]?([0-9\u0660-\u0669\u06F0-\u06F9]{1,3})[\]\)]?\s+(?:التاريخ|الصف\s+الثالث|صفحة|ص)\b"
)
_HEADER_NUM_PREFIX_RE = re.compile(
    r"^\s*[\[\(]?([0-9\u0660-\u0669\u06F0-\u06F9]{1,3})[\]\)]?\s*[|\-–—]\s*"
)


@dataclass
class ExtractedPage:
    pdf_page: int
    printed_page: str | None
    printed_page_raw: str | None
    source: str  # "native" | "ocr"
    ocr_model: str | None
    dpi: int
    native_chars: int
    raw_text: str
    unclear_count: int
    image_count: int
    map_count: int
    extracted_at: str
    from_cache: bool = False


@dataclass
class ExtractSummary:
    book: BookSpec
    pdf_path: Path
    total_pdf_pages: int
    requested_pages: list[int]
    pages: list[ExtractedPage]
    ocr_model: str | None
    resumed_count: int
    ocr_count: int
    native_count: int
    quota_exhausted: bool
    next_pending_page: int | None
    out_dir: Path


def parse_page_range(spec: str | None, total_pages: int) -> list[int]:
    """Parse 1-based page range like '30-60' or '1-5,10'; None means all pages."""
    if total_pages <= 0:
        return []
    if not spec or not spec.strip():
        return list(range(1, total_pages + 1))

    pages: set[int] = set()
    for part in spec.split(","):
        token = part.strip()
        if not token:
            continue
        if "-" in token:
            start_s, end_s = token.split("-", 1)
            start = int(start_s.strip())
            end = int(end_s.strip())
            if start > end:
                raise ValueError(f"Invalid page range '{token}': start > end")
            for p in range(max(1, start), min(total_pages, end) + 1):
                pages.add(p)
        else:
            p = int(token)
            if 1 <= p <= total_pages:
                pages.add(p)

    result = sorted(pages)
    if not result:
        raise ValueError(f"No valid pages in '{spec}' for PDF with {total_pages} pages.")
    return result


def detect_printed_page(text: str) -> tuple[str | None, str | None]:
    """Detect printed page number from header/footer lines.

    Returns (ascii_page, raw_digits). Returns (None, None) if unreliable.
    """
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    if not lines:
        return None, None

    candidates = lines[-3:][::-1] + lines[:3]
    for line in candidates:
        for pattern in (
            _FOOTER_WITH_NUM_RE,
            _FOOTER_NUM_FIRST_RE,
            _STANDALONE_PAGE_NUM_RE,
            _HEADER_NUM_PREFIX_RE,
        ):
            m = pattern.search(line)
            if not m:
                continue
            raw_digits = m.group(1)
            ascii_digits = raw_digits.translate(_DIGIT_MAP)
            try:
                num = int(ascii_digits)
            except ValueError:
                continue
            if 1 <= num <= 500:
                return str(num), raw_digits
    return None, None


def text_output_dir(book: BookSpec) -> Path:
    return TEXT_DIR / book.subject_id / book.slug


def _has_usable_native_text(text: str, min_chars: int) -> bool:
    stripped = text.strip()
    if len(stripped) < min_chars:
        return False
    arabic_chars = sum(1 for ch in stripped if "\u0600" <= ch <= "\u06FF")
    return arabic_chars >= max(10, int(len(stripped) * 0.15))


def _write_json_atomic(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_path.replace(path)


def _load_cached_page(path: Path) -> ExtractedPage | None:
    if not path.is_file() or path.stat().st_size == 0:
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        raw_text = str(payload.get("raw_text") or "").strip()
        if not raw_text:
            return None
        source = str(payload.get("source") or "")
        ocr_model = payload.get("ocr_model")
        if source == "ocr" and not ocr_model:
            return None
        return ExtractedPage(
            pdf_page=int(payload["pdf_page"]),
            printed_page=payload.get("printed_page"),
            printed_page_raw=payload.get("printed_page_raw"),
            source=source,
            ocr_model=ocr_model,
            dpi=int(payload.get("dpi") or 200),
            native_chars=int(payload.get("native_chars") or 0),
            raw_text=raw_text,
            unclear_count=int(payload.get("unclear_count") or raw_text.count(UNCLEAR_MARKER)),
            image_count=int(payload.get("image_count") or raw_text.count(IMAGE_MARKER)),
            map_count=int(payload.get("map_count") or raw_text.count(MAP_MARKER)),
            extracted_at=str(payload.get("extracted_at") or ""),
            from_cache=True,
        )
    except Exception:
        return None


def extract_book(
    book: BookSpec,
    pdf_path: Path,
    page_spec: str | None = None,
    dpi: int = 200,
    min_native_chars: int = 50,
    delay_seconds: float = 0.5,
    force: bool = False,
) -> ExtractSummary:
    """Extract text page-by-page with resumable disk cache."""
    try:
        import pymupdf
    except ImportError as exc:
        raise RuntimeError(
            "PyMuPDF is required. Run: pip install -r ingestion/requirements.txt"
        ) from exc

    out_dir = text_output_dir(book)
    pages_dir = out_dir / "pages"
    images_dir = out_dir / "images"
    pages_dir.mkdir(parents=True, exist_ok=True)
    images_dir.mkdir(parents=True, exist_ok=True)

    ocr_settings = None
    gemini_client = None

    extracted_pages: list[ExtractedPage] = []
    resumed_count = 0
    ocr_count = 0
    native_count = 0
    quota_exhausted = False
    blocked_pages: dict[int, str] = {}
    next_pending_page: int | None = None
    used_ocr_model: str | None = None

    with pymupdf.open(pdf_path) as doc:
        total_pdf_pages = len(doc)
        requested_pages = parse_page_range(page_spec, total_pdf_pages)

        for idx, page_num in enumerate(requested_pages):
            page_json_path = pages_dir / f"page_{page_num:03d}.json"
            if not force:
                cached = _load_cached_page(page_json_path)
                if cached is not None:
                    if not cached.printed_page:
                        pp, pp_raw = detect_printed_page(cached.raw_text)
                        if pp:
                            cached.printed_page = pp
                            cached.printed_page_raw = pp_raw
                            payload = asdict(cached)
                            payload.pop("from_cache", None)
                            _write_json_atomic(page_json_path, payload)
                    extracted_pages.append(cached)
                    resumed_count += 1
                    if cached.ocr_model:
                        used_ocr_model = cached.ocr_model
                    print(
                        f"[extract] page {page_num}/{total_pdf_pages}: "
                        f"resumed from cache ({cached.source}"
                        f"{', ' + cached.ocr_model if cached.ocr_model else ''})"
                    )
                    continue

            pdf_page_obj = doc[page_num - 1]
            native_text = pdf_page_obj.get_text("text") or ""
            native_chars = len(native_text.strip())

            if _has_usable_native_text(native_text, min_native_chars):
                raw_text = native_text.strip()
                source = "native"
                ocr_model = None
                native_count += 1
                print(
                    f"[extract] page {page_num}/{total_pdf_pages}: "
                    f"native text ({native_chars} chars)"
                )
            else:
                if ocr_settings is None:
                    ocr_settings = get_ocr_settings()
                    gemini_client = create_gemini_client(ocr_settings.api_key)
                used_ocr_model = ocr_settings.vision_model

                png_path = images_dir / f"page_{page_num:03d}.png"
                if png_path.is_file() and png_path.stat().st_size > 0:
                    png_bytes = png_path.read_bytes()
                else:
                    pix = pdf_page_obj.get_pixmap(dpi=dpi)
                    png_bytes = pix.tobytes("png")
                    png_path.write_bytes(png_bytes)

                print(
                    f"[extract] page {page_num}/{total_pdf_pages}: "
                    f"OCR via {ocr_settings.vision_model}..."
                )
                try:
                    raw_text = transcribe_page_image(
                        client=gemini_client,
                        model=ocr_settings.vision_model,
                        png_bytes=png_bytes,
                        api_key_for_redaction=ocr_settings.api_key,
                    )
                except QuotaExhaustedError as exc:
                    quota_exhausted = True
                    next_pending_page = page_num
                    print(
                        f"\nquota exhausted, resume later — saved {len(extracted_pages)}/"
                        f"{len(requested_pages)} pages to {pages_dir}. "
                        f"Stopped before page {page_num} ({exc})."
                    )
                    break
                except OcrBlockedError as exc:
                    blocked_pages[page_num] = exc.reason
                    print(
                        f"[extract] page {page_num}/{total_pdf_pages}: SKIPPED — {exc} "
                        f"Transcribe it by hand into {page_json_path.name} if it matters."
                    )
                    continue

                source = "ocr"
                ocr_model = ocr_settings.vision_model
                ocr_count += 1

                if delay_seconds > 0 and idx < len(requested_pages) - 1:
                    time.sleep(delay_seconds)

            printed_page, printed_page_raw = detect_printed_page(raw_text)
            page_record = ExtractedPage(
                pdf_page=page_num,
                printed_page=printed_page,
                printed_page_raw=printed_page_raw,
                source=source,
                ocr_model=ocr_model,
                dpi=dpi,
                native_chars=native_chars,
                raw_text=raw_text,
                unclear_count=raw_text.count(UNCLEAR_MARKER),
                image_count=raw_text.count(IMAGE_MARKER),
                map_count=raw_text.count(MAP_MARKER),
                extracted_at=datetime.now(timezone.utc).isoformat(),
                from_cache=False,
            )
            payload = asdict(page_record)
            payload.pop("from_cache", None)
            _write_json_atomic(page_json_path, payload)
            extracted_pages.append(page_record)

    # Merge with pages completed by earlier runs (e.g. TOC/offset pages, other ranges)
    # so a narrow re-run never hides pages that are already cached on disk.
    manifest_path = out_dir / "manifest.json"
    previous_completed: set[int] = set()
    if manifest_path.is_file():
        try:
            previous = json.loads(manifest_path.read_text(encoding="utf-8"))
            previous_completed = {int(p) for p in previous.get("completed_pages", [])}
        except (ValueError, TypeError):
            previous_completed = set()
    all_completed = sorted(previous_completed | {p.pdf_page for p in extracted_pages})

    manifest = {
        "subject_id": book.subject_id,
        "book_id": book.book_id,
        "book_title": book.title,
        "book_slug": book.slug,
        "pdf_path": str(pdf_path),
        "total_pdf_pages": total_pdf_pages,
        "page_spec": page_spec or f"1-{total_pdf_pages}",
        "requested_pages": requested_pages,
        "completed_pages": all_completed,
        "ocr_model": used_ocr_model,
        "quota_exhausted": quota_exhausted,
        "next_pending_page": next_pending_page,
        "blocked_pages": {str(k): v for k, v in sorted(blocked_pages.items())},
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    _write_json_atomic(manifest_path, manifest)

    return ExtractSummary(
        book=book,
        pdf_path=pdf_path,
        total_pdf_pages=total_pdf_pages,
        requested_pages=requested_pages,
        pages=extracted_pages,
        ocr_model=used_ocr_model,
        resumed_count=resumed_count,
        ocr_count=ocr_count,
        native_count=native_count,
        quota_exhausted=quota_exhausted,
        next_pending_page=next_pending_page,
        out_dir=out_dir,
    )


def load_extracted_pages(book: BookSpec, page_spec: str | None = None) -> tuple[dict, list[ExtractedPage]]:
    """Load extracted pages from disk for downstream steps."""
    out_dir = text_output_dir(book)
    manifest_path = out_dir / "manifest.json"
    if not manifest_path.is_file():
        raise FileNotFoundError(
            f"No extracted manifest found at {manifest_path}. Run `extract` first."
        )
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    pages_dir = out_dir / "pages"
    target_pages = (
        parse_page_range(page_spec, int(manifest["total_pdf_pages"]))
        if page_spec
        else [int(p) for p in manifest.get("completed_pages", [])]
    )

    pages: list[ExtractedPage] = []
    for p in target_pages:
        cached = _load_cached_page(pages_dir / f"page_{p:03d}.json")
        if cached is None:
            raise FileNotFoundError(
                f"Missing extracted cache for page {p} in {pages_dir}. Run `extract` first."
            )
        pages.append(cached)
    return manifest, pages
