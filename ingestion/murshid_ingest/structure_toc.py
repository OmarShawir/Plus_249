"""TOC-first structure extraction and heading verification (Phase 2, iteration 2)."""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path

from .books import BookSpec
from .config import DATA_DIR, TEXT_DIR
from .extract import ExtractedPage, detect_printed_page, extract_book, parse_page_range
from .normalize_ar import normalize_arabic

STRUCTURE_DIR = DATA_DIR / "structure"

_DIGIT_MAP = str.maketrans(
    {
        **{chr(0x0660 + i): str(i) for i in range(10)},
        **{chr(0x06F0 + i): str(i) for i in range(10)},
    }
)

_ORDINAL_TO_INT = {
    "الاول": 1,
    "الأول": 1,
    "الثاني": 2,
    "الثالث": 3,
    "الرابع": 4,
    "الخامس": 5,
    "السادس": 6,
    "السابع": 7,
    "الثامن": 8,
    "التاسع": 9,
    "العاشر": 10,
    "الحادي عشر": 11,
    "الثاني عشر": 12,
    "الثالث عشر": 13,
    "الرابع عشر": 14,
    "الخامس عشر": 15,
    "السادس عشر": 16,
    "السابع عشر": 17,
    "الثامن عشر": 18,
    "التاسع عشر": 19,
    "العشرون": 20,
}

_UNIT_ORDINALS = {
    "الاولي": 1,
    "الأولى": 1,
    "الاول": 1,
    "الثانية": 2,
    "الثاني": 2,
    "الثالثة": 3,
    "الثالث": 3,
    "الرابعة": 4,
    "الرابع": 4,
    "الخامسة": 5,
    "الخامس": 5,
    "السادسة": 6,
    "السادس": 6,
}

_TOC_HEADER_NOISE_RE = re.compile(
    r"^(?:محتويات\s+الكتاب|رقم\s+المحتوى\s*/\s*الصفحة|التاريخ\s+للصف\s+الثالث)$"
)
_TRAILING_PAGE_RE = re.compile(
    r"(?:[/\s.…]+|^)([0-9\u0660-\u0669\u06F0-\u06F9]{1,3}|أ\s*[،,]\s*ب)\s*$"
)
_STRETCHED_TATWEEL_BRACKETS_RE = re.compile(r"\[([ـ\u0640]+|[ا-ي\u0640]+)\]")


@dataclass
class TocUnit:
    unit_number: int
    title: str
    printed_start: int | None
    pdf_start: int | None


@dataclass
class TocFrontMatter:
    unit: str | None
    title: str
    printed_start: str | int | None
    pdf_start: int | None


@dataclass
class TocLesson:
    unit: str | None
    lesson_number: int
    title: str
    printed_start: int | None
    pdf_start: int | None
    toc_page: int | None
    found_page: int | None
    found_pdf_page: int | None
    verify: bool
    status: str  # "ok" | "mismatch" | "missing_toc_page" | "not_extracted" | "not_found"


@dataclass
class OffsetCheck:
    pdf_page: int
    printed_page: int | None
    offset: int | None


def structure_draft_path(book: BookSpec) -> Path:
    return STRUCTURE_DIR / f"{book.slug}.draft.json"


def structure_approved_path(book: BookSpec) -> Path:
    return STRUCTURE_DIR / f"{book.slug}.json"


def _to_ascii_int(token: str) -> int | None:
    cleaned = token.strip().translate(_DIGIT_MAP)
    if cleaned.isdigit():
        val = int(cleaned)
        if 1 <= val <= 500:
            return val
    return None


def _clean_toc_line(line: str) -> str:
    # Repair stretched Arabic brackets like الثــ[ـــــــــانـية] -> الثانية
    cleaned = line.replace("[", "").replace("]", "")
    cleaned = re.sub(r"[\u0640]+", "", cleaned)
    # Remove dot/ellipsis leaders
    cleaned = re.sub(r"[.…]{2,}", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def _starts_new_toc_entry(line: str) -> bool:
    stripped = re.sub(r"^[0-9\u0660-\u0669]+[.\s/]+", "", line).strip()
    stripped = re.sub(r"^[.\s•\-–]+", "", stripped).strip()
    # Handle leading TOC section index like "٣ الوحدة ...", "هـ الوحدة ...", "ه الوحدة ..."
    stripped = re.sub(r"^(?:[0-9\u0660-\u0669]+|هـ|ه)\s+", "", stripped).strip()
    return bool(
        re.match(
            r"^(?:المقدمة|الأهداف|الاهداف|درس\s+مراجعة|الوحدة|الدرس|ملاحق\s+الكتاب)\b",
            stripped,
        )
    )


def _split_trailing_page(entry: str) -> tuple[str, str | int | None]:
    m = _TRAILING_PAGE_RE.search(entry)
    if not m:
        return entry.strip(" /"), None
    raw_page = m.group(1).strip()
    prefix = entry[: m.start()].strip(" /.")
    # Guard against mistaking year ranges like "1885 -1898" or "1881 -1885" as a page number
    if re.search(r"(?:18|19|20)[0-9]{2}\s*[-–]\s*$", prefix):
        return entry.strip(" /"), None
    if re.search(r"\(\s*(?:18|19|20)[0-9]{2}\s*[-–]\s*[0-9]{4}\s*\)\s*$", entry):
        return entry.strip(" /"), None

    num = _to_ascii_int(raw_page)
    if num is not None:
        return prefix, num
    return prefix, raw_page


def _parse_ordinal(text: str) -> int | None:
    norm = normalize_arabic(text)
    for k, v in _ORDINAL_TO_INT.items():
        if normalize_arabic(k) == norm:
            return v
    return _to_ascii_int(text)


def _parse_unit_number(text: str) -> int | None:
    norm = normalize_arabic(text)
    for k, v in _UNIT_ORDINALS.items():
        if normalize_arabic(k) == norm:
            return v
    return _to_ascii_int(text)


def parse_toc_pages(toc_texts: list[str], pdf_offset: int) -> tuple[list[TocUnit], list[TocLesson], list[TocFrontMatter], list[dict]]:
    """Parse raw OCR text of TOC pages into units, lessons, front_matter, and appendices."""
    raw_lines: list[str] = []
    for text in toc_texts:
        for ln in text.splitlines():
            cleaned = _clean_toc_line(ln)
            if not cleaned or _TOC_HEADER_NOISE_RE.match(cleaned):
                continue
            raw_lines.append(cleaned)

    # Combine wrapped multi-line TOC entries
    entries: list[str] = []
    for ln in raw_lines:
        if not entries or _starts_new_toc_entry(ln):
            entries.append(ln)
        else:
            entries[-1] = f"{entries[-1]} {ln}".strip()

    units: list[TocUnit] = []
    lessons: list[TocLesson] = []
    front_matter: list[TocFrontMatter] = []
    appendices: list[dict] = []
    current_unit_title: str | None = None

    for raw_entry in entries:
        # Remove leading TOC item numbers like "1 / ", "٣ ", "هـ ", "ه ", or ". "
        entry = re.sub(r"^(?:[0-9\u0660-\u0669]+\s*/\s*|[0-9\u0660-\u0669]+\s+|هـ\s+|ه\s+|[.\-•]+\s*)", "", raw_entry).strip()
        title_part, page_val = _split_trailing_page(entry)
        printed_int = page_val if isinstance(page_val, int) else None
        pdf_start = (printed_int + pdf_offset) if printed_int is not None else None

        unit_match = re.match(r"^الوحدة\s+(\S+)\s*[:：]?\s*(.*)$", title_part)
        if unit_match:
            ord_word = unit_match.group(1).rstrip(":：")
            rest = unit_match.group(2).strip(" :：")
            unit_num = _parse_unit_number(ord_word) or (len(units) + 1)
            full_unit_title = f"الوحدة {ord_word}: {rest}" if rest else f"الوحدة {ord_word}"
            current_unit_title = full_unit_title
            units.append(
                TocUnit(
                    unit_number=unit_num,
                    title=full_unit_title,
                    printed_start=printed_int,
                    pdf_start=pdf_start,
                )
            )
            continue

        lesson_match = re.match(
            r"^الدرس\s+((?:الحادي|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع)\s+عشر|\S+)\s*[:：]?\s*(.*)$",
            title_part,
        )
        if lesson_match:
            ord_token = lesson_match.group(1).rstrip(":：")
            lesson_title = lesson_match.group(2).strip(" :：")
            lesson_num = _parse_ordinal(ord_token) or (len(lessons) + 1)
            lessons.append(
                TocLesson(
                    unit=current_unit_title,
                    lesson_number=lesson_num,
                    title=lesson_title,
                    printed_start=printed_int,
                    pdf_start=pdf_start,
                    toc_page=printed_int,
                    found_page=None,
                    found_pdf_page=None,
                    verify=True,
                    status="missing_toc_page" if printed_int is None else "not_extracted",
                )
            )
            continue

        if re.match(r"^(?:المقدمة|الأهداف|الاهداف|درس\s+مراجعة)\b", title_part):
            front_matter.append(
                TocFrontMatter(
                    unit=current_unit_title,
                    title=title_part,
                    printed_start=page_val,
                    pdf_start=pdf_start,
                )
            )
            continue

        if re.match(r"^ملاحق\s+الكتاب\b", title_part):
            appendices.append(
                {
                    "title": title_part,
                    "printed_start": printed_int,
                    "pdf_start": pdf_start,
                }
            )
            continue

    return units, lessons, front_matter, appendices


def verify_pdf_offset(pages: list[ExtractedPage]) -> tuple[int, list[OffsetCheck]]:
    """Verify pdf_offset = pdf_page - printed_page across the provided pages."""
    checks: list[OffsetCheck] = []
    offsets: list[int] = []
    for p in pages:
        pp = p.printed_page
        if not pp:
            pp, _ = detect_printed_page(p.raw_text)
        printed_int = int(pp) if pp and pp.isdigit() else None
        off = (p.pdf_page - printed_int) if printed_int is not None else None
        if off is not None:
            offsets.append(off)
        checks.append(OffsetCheck(pdf_page=p.pdf_page, printed_page=printed_int, offset=off))

    if not offsets:
        raise RuntimeError("Could not detect printed page numbers on any offset-check page.")
    if len(set(offsets)) > 1:
        raise RuntimeError(f"Inconsistent PDF offsets detected across check pages: {checks}")
    return offsets[0], checks


def _load_available_cached_pages(book: BookSpec) -> dict[int, ExtractedPage]:
    pages_dir = TEXT_DIR / book.subject_id / book.slug / "pages"
    cached: dict[int, ExtractedPage] = {}
    if not pages_dir.is_dir():
        return cached
    for path in sorted(pages_dir.glob("page_*.json")):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            raw_text = str(payload.get("raw_text") or "").strip()
            if not raw_text:
                continue
            pdf_page = int(payload["pdf_page"])
            pp = payload.get("printed_page")
            if not pp:
                pp, _ = detect_printed_page(raw_text)
            cached[pdf_page] = ExtractedPage(
                pdf_page=pdf_page,
                printed_page=pp,
                printed_page_raw=payload.get("printed_page_raw"),
                source=str(payload.get("source") or "ocr"),
                ocr_model=payload.get("ocr_model"),
                dpi=int(payload.get("dpi") or 200),
                native_chars=int(payload.get("native_chars") or 0),
                raw_text=raw_text,
                unclear_count=int(payload.get("unclear_count") or 0),
                image_count=int(payload.get("image_count") or 0),
                map_count=int(payload.get("map_count") or 0),
                extracted_at=str(payload.get("extracted_at") or ""),
                from_cache=True,
            )
        except Exception:
            continue
    return cached


def _ordinal_variants_for_number(n: int) -> list[str]:
    return [k for k, v in _ORDINAL_TO_INT.items() if v == n]


def _page_matches_lesson_heading(page_text: str, lesson: TocLesson) -> bool:
    """Match a lesson heading line (normalized Arabic) in the page's OCR text."""
    lines = [normalize_arabic(ln) for ln in page_text.splitlines() if ln.strip()]
    ord_norms = [normalize_arabic(o) for o in _ordinal_variants_for_number(lesson.lesson_number)]
    title_norm = normalize_arabic(lesson.title)
    # Strip trailing year ranges like "1885 - 1898" from title when matching body heading
    title_core = re.sub(r"\(?\s*(?:18|19|20)[0-9]{2}.*$", "", title_norm).strip()
    title_words = [w for w in title_core.split() if len(w) >= 3]

    for idx, ln in enumerate(lines):
        # Look for exact "الدرس <ordinal>" heading line
        for ord_n in ord_norms:
            if re.match(rf"^الدرس\s+{re.escape(ord_n)}(?:\b|$)(?!\s*عشر)", ln):
                return True
        # Fallback: heading-style line containing at least first 3 words of lesson title
        if len(title_words) >= 3:
            prefix = " ".join(title_words[:3])
            if ln.startswith(prefix) or (idx < 6 and prefix in ln and len(ln.split()) <= 12):
                return True
    return False


def verify_lessons_against_ocr(
    lessons: list[TocLesson],
    cached_pages: dict[int, ExtractedPage],
    pdf_offset: int,
    window: int = 6,
    min_body_pdf_page: int | None = None,
) -> None:
    """Search cached OCR pages in (printed_start + offset ± window) for each lesson heading."""
    body_start = min_body_pdf_page if min_body_pdf_page is not None else (pdf_offset + 1)
    for i, lesson in enumerate(lessons):
        if lesson.toc_page is not None:
            center_pdf = lesson.toc_page + pdf_offset
        else:
            prev_toc = next((lessons[j].toc_page for j in range(i - 1, -1, -1) if lessons[j].toc_page is not None), None)
            next_toc = next((lessons[j].toc_page for j in range(i + 1, len(lessons)) if lessons[j].toc_page is not None), None)
            if prev_toc is not None and next_toc is not None:
                center_pdf = ((prev_toc + next_toc) // 2) + pdf_offset
            elif prev_toc is not None:
                center_pdf = prev_toc + 4 + pdf_offset
            else:
                center_pdf = 1 + pdf_offset

        lo = max(body_start, center_pdf - window)
        hi = center_pdf + window
        candidate_pages = [cached_pages[p] for p in range(lo, hi + 1) if p in cached_pages]

        if not candidate_pages:
            lesson.status = "missing_toc_page" if lesson.toc_page is None else "not_extracted"
            lesson.verify = True
            continue

        matched_page: ExtractedPage | None = None
        for page in candidate_pages:
            if _page_matches_lesson_heading(page.raw_text, lesson):
                matched_page = page
                break

        if matched_page is None:
            if center_pdf not in cached_pages:
                lesson.status = "not_extracted"
            else:
                lesson.status = "not_found"
            lesson.verify = True
            continue

        printed_int = (
            int(matched_page.printed_page)
            if matched_page.printed_page and matched_page.printed_page.isdigit()
            else (matched_page.pdf_page - pdf_offset)
        )
        lesson.found_pdf_page = matched_page.pdf_page
        lesson.found_page = printed_int
        if lesson.toc_page is None:
            lesson.status = "missing_toc_page"
            lesson.verify = True
        elif printed_int != lesson.toc_page:
            lesson.status = "mismatch"
            lesson.verify = True
        else:
            lesson.status = "ok"
            lesson.verify = False


def format_mismatch_table(lessons: list[TocLesson], offset_checks: list[OffsetCheck], pdf_offset: int) -> str:
    lines = [
        f"PDF Offset Verification (pdf_offset={pdf_offset}):",
        "| PDF Page | Printed Page | Offset |",
        "|---:|---:|---:|",
    ]
    for chk in offset_checks:
        lines.append(f"| {chk.pdf_page} | {chk.printed_page or '-'} | {chk.offset if chk.offset is not None else '-'} |")

    lines.extend(
        [
            "",
            "TOC vs Body Heading Verification Table:",
            "| # | Lesson | toc_page | found_page | found_pdf | verify | status |",
            "|---:|:---|---:|---:|---:|:---:|:---|",
        ]
    )
    for lsn in lessons:
        lines.append(
            f"| {lsn.lesson_number} | {lsn.title} | "
            f"{lsn.toc_page if lsn.toc_page is not None else '-'} | "
            f"{lsn.found_page if lsn.found_page is not None else '-'} | "
            f"{lsn.found_pdf_page if lsn.found_pdf_page is not None else '-'} | "
            f"{'true' if lsn.verify else 'false'} | {lsn.status} |"
        )
    return "\n".join(lines)


def run_structure_from_toc(
    book: BookSpec,
    pdf_path: Path,
    toc_pages_spec: str = "6-8",
    offset_pages_spec: str = "9-11",
    window: int = 6,
) -> tuple[Path, dict, str]:
    """OCR TOC + offset pages, parse draft structure, verify against cached OCR pages."""
    toc_summary = extract_book(book=book, pdf_path=pdf_path, page_spec=toc_pages_spec)
    if toc_summary.quota_exhausted:
        raise RuntimeError("quota exhausted, resume later")

    offset_summary = extract_book(book=book, pdf_path=pdf_path, page_spec=offset_pages_spec)
    if offset_summary.quota_exhausted:
        raise RuntimeError("quota exhausted, resume later")

    pdf_offset, offset_checks = verify_pdf_offset(offset_summary.pages)
    toc_texts = [p.raw_text for p in sorted(toc_summary.pages, key=lambda x: x.pdf_page)]

    units, lessons, front_matter, appendices = parse_toc_pages(toc_texts, pdf_offset=pdf_offset)
    cached_pages = _load_available_cached_pages(book)
    max_toc_page = max(p.pdf_page for p in toc_summary.pages)
    verify_lessons_against_ocr(
        lessons,
        cached_pages=cached_pages,
        pdf_offset=pdf_offset,
        window=window,
        min_body_pdf_page=max_toc_page + 1,
    )

    first_lesson_pdf = next((l.found_pdf_page or l.pdf_start for l in lessons if (l.found_pdf_page or l.pdf_start)), None)
    draft = {
        "status": "DRAFT_NEEDS_HUMAN_APPROVAL",
        "approved_target": str(structure_approved_path(book)),
        "subject_id": book.subject_id,
        "book_id": book.book_id,
        "book_slug": book.slug,
        "book_title": book.title,
        "ocr_model": toc_summary.ocr_model,
        "toc_pages": toc_pages_spec,
        "pdf_offset": pdf_offset,
        "offset_verification": [asdict(c) for c in offset_checks],
        "first_lesson_pdf_page": first_lesson_pdf,
        "appendix_pdf_start": None,
        "units": [asdict(u) for u in units],
        "front_matter": [asdict(f) for f in front_matter],
        "lessons": [asdict(l) for l in lessons],
        "appendices": appendices,
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }

    out_path = structure_draft_path(book)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(draft, ensure_ascii=False, indent=2), encoding="utf-8")

    table_str = format_mismatch_table(lessons, offset_checks=offset_checks, pdf_offset=pdf_offset)
    return out_path, draft, table_str
