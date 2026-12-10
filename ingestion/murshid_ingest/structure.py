"""Heading detection and block classification (unit -> lesson -> kind)."""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from .books import BookSpec
from .clean import CleanedPage, load_cleaned_pages
from .config import STRUCTURED_DIR

ChunkKind = Literal["text", "definition", "worked_example", "exercise"]

# Configurable structural patterns in one place (Section 11, Phase 2 item 6)
STRUCTURE_PATTERNS = {
    "unit": re.compile(
        r"^(?:الوحدة|الباب|الفصل|المحور)\s+(?:الأولى|الثانية|الثالثة|الرابعة|الخامسة|السادسة|السابعة|الثامنة|التاسعة|العاشرة|الأول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|[0-9\u0660-\u0669]+)\b.*$"
    ),
    "lesson": re.compile(
        r"^(?:الدرس)\s+(?:الأول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|الحادي\s+عشر|الثاني\s+عشر|الثالث\s+عشر|الرابع\s+عشر|الخامس\s+عشر|السادس\s+عشر|السابع\s+عشر|الثامن\s+عشر|التاسع\s+عشر|العشرون|[0-9\u0660-\u0669]+)\b.*$"
    ),
    "exercise_heading": re.compile(
        r"^(?:أسئلة|الأسئلة|أسئلة\s+عامة|أسئلة\s+الدرس|أسئلة\s+الوحدة|تمرين|تمارين|تدريب|تدريبات|نشاط|أنشطة|تقويم|اختبر\s+نفسك)\b.*$"
    ),
    "worked_example": re.compile(
        r"^(?:مثال(?:\s*\(?[0-9\u0660-\u0669]+\)?)?\s*:|نموذج\s+محلول|حل\s+المثال|الحل\s*:)"
    ),
    "definition": re.compile(
        r"^(?:تعريف(?:\s+[^:]{1,40})?\s*:|المقصود\s+بـ|يُعرّف|تُعرّف|مفهوم\s+[^:]{1,40}\s*:)"
    ),
    "caption": re.compile(
        r"^(?:خريطة\s+رقم|صورة\s+رقم|شكل\s+رقم|جدول\s+رقم)\b"
    ),
    "list_item": re.compile(
        r"^(?:[0-9\u0660-\u0669]+[\.\-\)]|[أابجدهوزحطيكلمنسعفصقرشتثخذضظغ][\.\-\)]|[-•*])\s+"
    ),
}


@dataclass
class StructuredBlock:
    block_id: int
    pdf_page_start: int
    pdf_page_end: int
    printed_page_start: str | None
    printed_page_end: str | None
    unit: str | None
    lesson: str | None
    subheading: str | None
    heading_path: str | None
    kind: ChunkKind
    text: str


def structured_output_dir(book: BookSpec) -> Path:
    return STRUCTURED_DIR / book.subject_id / book.slug


def _clean_heading_label(text: str) -> str:
    return re.sub(r"[:：]+$", "", text.strip()).strip()


def _is_subheading_candidate(para: str) -> bool:
    stripped = para.strip()
    if not stripped or len(stripped) > 100:
        return False
    if STRUCTURE_PATTERNS["caption"].match(stripped):
        return False
    if STRUCTURE_PATTERNS["list_item"].match(stripped):
        return False
    if "\n" in stripped or '"' in stripped or "«" in stripped:
        return False
    words = stripped.split()
    if len(words) > 7:
        return False
    if stripped.endswith(":"):
        return True
    # Short standalone title without terminal period/comma/question mark
    if len(words) <= 6 and not re.search(r"[.،؟!؛]$", stripped):
        return True
    return False


def _build_heading_path(
    unit: str | None,
    lesson: str | None,
    subheading: str | None,
) -> str | None:
    parts = [p for p in (unit, lesson, subheading) if p]
    return " > ".join(parts) if parts else None


def _classify_paragraph(para: str, in_exercise_section: bool) -> ChunkKind:
    stripped = para.strip()
    if STRUCTURE_PATTERNS["exercise_heading"].match(stripped):
        return "exercise"
    if in_exercise_section:
        if STRUCTURE_PATTERNS["list_item"].match(stripped) or len(stripped.split()) <= 60:
            return "exercise"
    if STRUCTURE_PATTERNS["worked_example"].match(stripped):
        return "worked_example"
    if STRUCTURE_PATTERNS["definition"].match(stripped):
        return "definition"
    return "text"


def structure_pages(pages: list[CleanedPage]) -> list[StructuredBlock]:
    """Convert cleaned pages into structured blocks with unit/lesson/heading_path/kind."""
    raw_paras: list[tuple[CleanedPage, str]] = []
    for page in pages:
        if not page.clean_text.strip():
            continue
        for para in page.clean_text.split("\n\n"):
            p = para.strip()
            if p:
                raw_paras.append((page, p))

    blocks: list[StructuredBlock] = []
    unit: str | None = None
    lesson: str | None = None
    subheading: str | None = None
    in_exercise_section = False
    pending_lesson_prefix: str | None = None
    pending_unit_prefix: str | None = None

    idx = 0
    while idx < len(raw_paras):
        page, para = raw_paras[idx]

        # Check unit heading
        if STRUCTURE_PATTERNS["unit"].match(para):
            label = _clean_heading_label(para)
            # If the unit header is just "الوحدة الأولى :" and next paragraph is its title
            if len(label.split()) <= 3 and idx + 1 < len(raw_paras) and _is_subheading_candidate(raw_paras[idx + 1][1]):
                idx += 1
                next_title = _clean_heading_label(raw_paras[idx][1])
                unit = f"{label}: {next_title}"
            else:
                unit = label
            lesson = None
            subheading = None
            in_exercise_section = False
            pending_unit_prefix = None
            idx += 1
            continue

        # Check lesson heading
        if STRUCTURE_PATTERNS["lesson"].match(para):
            label = _clean_heading_label(para)
            if (
                len(label.split()) <= 3
                and idx + 1 < len(raw_paras)
                and _is_subheading_candidate(raw_paras[idx + 1][1])
                and not STRUCTURE_PATTERNS["exercise_heading"].match(raw_paras[idx + 1][1])
            ):
                idx += 1
                next_title = _clean_heading_label(raw_paras[idx][1])
                lesson = f"{label}: {next_title}"
            else:
                lesson = label
            subheading = None
            in_exercise_section = False
            pending_lesson_prefix = None
            idx += 1
            continue

        # Check exercise section heading
        if STRUCTURE_PATTERNS["exercise_heading"].match(para):
            subheading = _clean_heading_label(para)
            in_exercise_section = True
            # If the heading itself has inline questions after newline/colon, keep as block
            if len(para.split()) > 5 or "\n" in para:
                blocks.append(
                    StructuredBlock(
                        block_id=len(blocks),
                        pdf_page_start=page.pdf_page,
                        pdf_page_end=page.pdf_page,
                        printed_page_start=page.printed_page,
                        printed_page_end=page.printed_page,
                        unit=unit,
                        lesson=lesson,
                        subheading=subheading,
                        heading_path=_build_heading_path(unit, lesson, subheading),
                        kind="exercise",
                        text=para,
                    )
                )
            idx += 1
            continue

        # Check subheading (not definitions/examples; in exercise sections only exit if not a list prompt)
        if (
            _is_subheading_candidate(para)
            and not STRUCTURE_PATTERNS["definition"].match(para)
            and not STRUCTURE_PATTERNS["worked_example"].match(para)
        ):
            subheading = _clean_heading_label(para)
            in_exercise_section = False
            idx += 1
            continue

        kind = _classify_paragraph(para, in_exercise_section=in_exercise_section)
        if in_exercise_section and kind != "exercise":
            in_exercise_section = False

        # Merge consecutive exercise items into a single exercise block per section/page run
        if kind == "exercise" and blocks and blocks[-1].kind == "exercise" and blocks[-1].lesson == lesson and blocks[-1].subheading == subheading:
            prev = blocks[-1]
            prev.text = f"{prev.text}\n{para}"
            prev.pdf_page_end = page.pdf_page
            if page.printed_page:
                prev.printed_page_end = page.printed_page
            idx += 1
            continue

        # Keep worked example + its immediate "الحل:" block together
        if (
            blocks
            and blocks[-1].kind == "worked_example"
            and blocks[-1].lesson == lesson
            and (
                re.match(r"^(?:الحل|الإجابة)\s*[:：]", para)
                or (kind == "text" and len(blocks[-1].text.split()) < 150 and len(para.split()) < 200)
            )
        ):
            prev = blocks[-1]
            prev.text = f"{prev.text}\n\n{para}"
            prev.pdf_page_end = page.pdf_page
            if page.printed_page:
                prev.printed_page_end = page.printed_page
            idx += 1
            continue

        blocks.append(
            StructuredBlock(
                block_id=len(blocks),
                pdf_page_start=page.pdf_page,
                pdf_page_end=page.pdf_page,
                printed_page_start=page.printed_page,
                printed_page_end=page.printed_page,
                unit=unit,
                lesson=lesson,
                subheading=subheading,
                heading_path=_build_heading_path(unit, lesson, subheading),
                kind=kind,
                text=para,
            )
        )
        idx += 1

    return blocks


def structure_book(book: BookSpec, page_spec: str | None = None) -> list[StructuredBlock]:
    manifest, cleaned_pages = load_cleaned_pages(book, page_spec=page_spec)
    blocks = structure_pages(cleaned_pages)

    out_dir = structured_output_dir(book)
    out_dir.mkdir(parents=True, exist_ok=True)
    payload = {
        "subject_id": book.subject_id,
        "book_id": book.book_id,
        "book_title": book.title,
        "book_slug": book.slug,
        "ocr_model": manifest.get("ocr_model"),
        "page_spec": page_spec or manifest.get("page_spec"),
        "block_count": len(blocks),
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "blocks": [asdict(b) for b in blocks],
    }
    (out_dir / "blocks.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return blocks


def load_structured_blocks(book: BookSpec) -> tuple[dict, list[StructuredBlock]]:
    blocks_path = structured_output_dir(book) / "blocks.json"
    if not blocks_path.is_file():
        raise FileNotFoundError(
            f"No structured blocks found at {blocks_path}. Run `structure` first."
        )
    payload = json.loads(blocks_path.read_text(encoding="utf-8"))
    blocks = [StructuredBlock(**b) for b in payload.get("blocks", [])]
    return payload, blocks
