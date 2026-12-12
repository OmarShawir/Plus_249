"""Approved-structure-driven, heading-aware textbook chunking (Phase 2, iteration 2)."""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import asdict, dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from .books import BookSpec
from .clean import CleanedPage, load_cleaned_pages
from .config import CHUNKS_DIR
from .normalize_ar import normalize_arabic
from .structure_toc import structure_approved_path

ChunkKind = Literal[
    "text",
    "definition",
    "worked_example",
    "exercise",
    "front_matter",
    "appendix",
]

_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.؟!؛])\s+")
_MARKDOWN_H2_RE = re.compile(r"^#{2,3}\s+(.+?)\s*$")
_LESSON_HEADING_RE = re.compile(
    r"^(?:الدرس)\s+(?:الأول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|الحادي\s+عشر|الثاني\s+عشر|الثالث\s+عشر|الرابع\s+عشر|الخامس\s+عشر|السادس\s+عشر|السابع\s+عشر|الثامن\s+عشر|التاسع\s+عشر|العشرون|\(?\s*[0-9\u0660-\u0669]+\s*\)?)(?:\s|:|$).*$"
)
_UNIT_HEADING_RE = re.compile(
    r"^(?:الوحدة|الباب|الفصل|المحور)\s+(?:الأولى|الثانية|الثالثة|الرابعة|الخامسة|السادسة|الأول|الثاني|الثالث|الرابع|الخامس|السادس|[0-9\u0660-\u0669]+)\b.*$"
)
_EXERCISE_HEADING_RE = re.compile(
    r"^(?:أسئلة|الأسئلة|أسئلة\s+عامة|أسئلة\s+الدرس|أسئلة\s+الوحدة|تمرين|تمارين|تدريب|تدريبات|نشاط|أنشطة|تقويم|اختبر\s+نفسك)\b.*$"
)
_LIST_ITEM_START_RE = re.compile(
    r"^(?:[0-9\u0660-\u0669]+[\.\-\)]|[أابجدهوزحطيكلمنسعفصقرشتثخذضظغ][\.\-\)]|[-•*])\s+"
)
# Wider than _LIST_ITEM_START_RE: also "1 - ", "۱." (Extended Arabic-Indic digits) and "( أ )".
# Used only inside a questions block, so numbered section headings elsewhere keep working.
_EXERCISE_ITEM_START_RE = re.compile(
    r"^(?:"
    r"[0-9\u0660-\u0669\u06F0-\u06F9]+\s?[\.\-\)/]"  # 1. / 1 - / ١) / ۱. / 1/
    r"|[أابجدهوزحطيكلمنسعفصقرشتثخذضظغ]\s?[\.\-\)]"  # أ. / ب - / ج)
    r"|\(\s*(?:[0-9\u0660-\u0669\u06F0-\u06F9]+|[أابجدهوزحطيكلمنسعفصقرشتثخذضظغ])\s*\)"  # ( أ ) / (1)
    r"|[-•*]"
    r")\s+"
)
_ORDINAL_BULLET_RE = re.compile(
    r"^(?:أولاً|ثانياً|ثالثاً|رابعاً|خامساً|سادساً|سابعاً|ثامناً|تاسعاً|عاشراً)\s*[:：]?$"
)
_LIST_INTRO_RE = re.compile(r"(?:الآتي|الآتية|الاتي|الاتية|يلي|التالي|التالية|كالآتي|كالتالي)\s*[:：]?\s*$")
_CAPTION_RE = re.compile(r"^(?:خريطة\s+رقم|صورة\s+رقم|شكل\s+رقم|جدول\s+رقم)\b")
_DEFINITION_RE = re.compile(
    r"^(?:تعريف(?:\s+[^:]{1,40})?\s*:|المقصود\s+بـ|يُعرّف|تُعرّف|مفهوم\s+[^:]{1,40}\s*:)"
)
_WORKED_EXAMPLE_RE = re.compile(
    r"^(?:مثال(?:\s*\(?[0-9\u0660-\u0669]+\)?)?\s*:|نموذج\s+محلول|حل\s+المثال|الحل\s*:)"
)
_APPENDIX_PAGE_RE = re.compile(r"^(?:ملاحق\s+الكتاب|الملاحق|ملحق\s*\(?[0-9\u0660-\u0669]*\)?)\b")

_ORDINAL_NAMES = {
    1: "الأول",
    2: "الثاني",
    3: "الثالث",
    4: "الرابع",
    5: "الخامس",
    6: "السادس",
    7: "السابع",
    8: "الثامن",
    9: "التاسع",
    10: "العاشر",
    11: "الحادي عشر",
    12: "الثاني عشر",
}


@dataclass(frozen=True)
class ApprovedLesson:
    unit: str | None
    lesson_number: int
    title: str
    printed_start: int | None
    pdf_start: int


@dataclass(frozen=True)
class ApprovedUnit:
    title: str
    pdf_start: int


@dataclass(frozen=True)
class ApprovedStructure:
    subject_id: str
    book_slug: str
    book_title: str
    pdf_offset: int
    first_lesson_pdf_page: int
    appendix_pdf_start: int | None
    lessons: list[ApprovedLesson]
    units: tuple[ApprovedUnit, ...] = ()

    def unit_intro_for_page(self, pdf_page: int) -> ApprovedUnit | None:
        """Return the unit whose intro pages (cover, objectives, تمهيد) contain `pdf_page`.

        A unit intro runs from the unit's first page up to the page before its first lesson.
        """
        for unit in self.units:
            first_lesson = min(
                (l.pdf_start for l in self.lessons if l.unit == unit.title and l.pdf_start >= unit.pdf_start),
                default=None,
            )
            if first_lesson is not None and unit.pdf_start <= pdf_page < first_lesson:
                return unit
        return None


@dataclass
class TextChunk:
    chunk_index: int
    unit: str | None
    lesson_number: int | None
    lesson_title: str | None
    lesson: str | None
    heading_path: str | None
    pdf_page_start: int
    pdf_page_end: int
    printed_page: str | None
    kind: ChunkKind
    retrievable: bool
    content: str
    content_norm: str
    word_count: int
    char_count: int
    content_hash: str


@dataclass
class _ParaUnit:
    pdf_page: int
    printed_page: str | None
    text: str


@dataclass
class _SectionPiece:
    section_heading: str | None
    kind: ChunkKind
    retrievable: bool
    pdf_page_start: int
    pdf_page_end: int
    printed_page_start: str | None
    printed_page_end: str | None
    text: str
    # (pdf_page, printed_page) of each "\n\n"-separated paragraph in `text`, so a long
    # section split across several chunks can cite the pages each chunk really covers.
    para_pages: list[tuple[int, str | None]] = field(default_factory=list)


def chunks_output_dir(book: BookSpec) -> Path:
    return CHUNKS_DIR / book.subject_id / book.slug


def load_approved_structure(book: BookSpec, structure_path: Path | None = None) -> ApprovedStructure:
    """Load ONLY an approved structure file (never auto-falls back to .draft.json)."""
    target = structure_path or structure_approved_path(book)
    if target.name.endswith(".draft.json"):
        raise ValueError(
            f"Refusing to chunk from draft file '{target}'. "
            f"Review and approve it first as '{structure_approved_path(book)}'."
        )
    if not target.is_file():
        raise FileNotFoundError(
            f"Approved structure file not found at {target}. "
            f"Run `structure-from-toc`, review the draft, and save the approved file as "
            f"{structure_approved_path(book)}."
        )

    payload = json.loads(target.read_text(encoding="utf-8"))
    if str(payload.get("status") or "").startswith("DRAFT"):
        raise ValueError(
            f"Structure file '{target}' still has DRAFT status. Approve it before chunking."
        )

    pdf_offset = int(payload.get("pdf_offset") or 0)
    raw_lessons = payload.get("lessons") or []
    if not raw_lessons:
        raise ValueError(f"Approved structure file '{target}' contains no lessons.")

    lessons: list[ApprovedLesson] = []
    for item in raw_lessons:
        printed_start = item.get("printed_start")
        if printed_start is None:
            printed_start = item.get("found_page")
        pdf_start = item.get("pdf_start") or item.get("found_pdf_page")
        if pdf_start is None and printed_start is not None:
            pdf_start = int(printed_start) + pdf_offset
        if pdf_start is None:
            raise ValueError(
                f"Lesson {item.get('lesson_number')} ('{item.get('title')}') is missing pdf_start/printed_start in {target}."
            )
        lessons.append(
            ApprovedLesson(
                unit=item.get("unit"),
                lesson_number=int(item["lesson_number"]),
                title=str(item["title"]).strip(),
                printed_start=int(printed_start) if printed_start is not None else None,
                pdf_start=int(pdf_start),
            )
        )

    lessons.sort(key=lambda l: l.pdf_start)
    first_lesson_pdf = payload.get("first_lesson_pdf_page")
    first_lesson_pdf_page = int(first_lesson_pdf) if first_lesson_pdf is not None else lessons[0].pdf_start
    appendix_pdf = payload.get("appendix_pdf_start")
    appendix_pdf_start = int(appendix_pdf) if appendix_pdf is not None else None

    units = tuple(
        sorted(
            (
                ApprovedUnit(title=str(u["title"]).strip(), pdf_start=int(u["pdf_start"]))
                for u in (payload.get("units") or [])
                if u.get("pdf_start") is not None
            ),
            key=lambda u: u.pdf_start,
        )
    )

    return ApprovedStructure(
        subject_id=str(payload.get("subject_id") or book.subject_id),
        book_slug=str(payload.get("book_slug") or book.slug),
        book_title=str(payload.get("book_title") or book.title),
        pdf_offset=pdf_offset,
        first_lesson_pdf_page=first_lesson_pdf_page,
        appendix_pdf_start=appendix_pdf_start,
        lessons=lessons,
        units=units,
    )


def _format_printed_page(start: str | None, end: str | None) -> str | None:
    if start and end:
        return start if start == end else f"{start}-{end}"
    return start or end or None


def _word_count(text: str) -> int:
    return len(text.split())


def _split_long_text(text: str, max_words: int) -> list[str]:
    if _word_count(text) <= max_words:
        return [text]
    sentences = [s.strip() for s in _SENTENCE_SPLIT_RE.split(text) if s.strip()]
    if len(sentences) <= 1:
        words = text.split()
        return [" ".join(words[i : i + max_words]) for i in range(0, len(words), max_words)]

    parts: list[str] = []
    cur: list[str] = []
    cur_words = 0
    for sent in sentences:
        sw = _word_count(sent)
        if cur and cur_words + sw > max_words:
            parts.append(" ".join(cur))
            cur = [sent]
            cur_words = sw
        else:
            cur.append(sent)
            cur_words += sw
    if cur:
        parts.append(" ".join(cur))
    return parts


def _tail_overlap_text(text: str, target_words: int) -> str:
    if target_words <= 0:
        return ""
    sentences = [s.strip() for s in _SENTENCE_SPLIT_RE.split(text) if s.strip()]
    if len(sentences) > 1:
        picked: list[str] = []
        total = 0
        for sent in reversed(sentences):
            sw = _word_count(sent)
            if picked and total + sw > int(target_words * 1.4):
                break
            picked.append(sent)
            total += sw
            if total >= target_words:
                break
        if picked and total <= int(target_words * 1.6):
            return " ".join(reversed(picked))
    words = text.split()
    return " ".join(words[-target_words:]) if len(words) > target_words else ""


def _clean_heading_label(text: str) -> str:
    stripped = re.sub(r"^#{1,6}\s+", "", text.strip())
    return re.sub(r"[:：]+$", "", stripped).strip()


def _is_section_heading(para: str) -> str | None:
    """Return clean section heading label if `para` is a `##` or Arabic section heading."""
    stripped = para.strip()
    if not stripped:
        return None
    md = _MARKDOWN_H2_RE.match(stripped)
    if md:
        return _clean_heading_label(md.group(1))
    if "\n" in stripped or len(stripped) > 100:
        return None
    if _CAPTION_RE.match(stripped) or _LIST_ITEM_START_RE.match(stripped) or _ORDINAL_BULLET_RE.match(stripped):
        return None
    if _EXERCISE_HEADING_RE.match(stripped) or _LESSON_HEADING_RE.match(stripped) or _UNIT_HEADING_RE.match(stripped):
        return None
    if '"' in stripped or "«" in stripped:
        return None
    words = stripped.split()
    if len(words) > 8:
        return None
    # "تهدف إلى الآتي :" / "وهي كما يلي :" introduce a list, often the tail of a sentence
    # OCR split off the previous paragraph; treating them as headings orphans the list.
    if _LIST_INTRO_RE.search(stripped):
        return None
    if stripped.endswith(":"):
        return _clean_heading_label(stripped)
    if len(words) <= 6 and not re.search(r"[.،؟!؛]$", stripped):
        return _clean_heading_label(stripped)
    return None


def _matches_lesson_start(para: str, lesson: ApprovedLesson) -> bool:
    norm = normalize_arabic(para)
    ord_name = _ORDINAL_NAMES.get(lesson.lesson_number)
    if ord_name and re.match(rf"^الدرس\s+{re.escape(normalize_arabic(ord_name))}\b(?!\s*عشر)", norm):
        return True
    if re.match(rf"^الدرس\s+\(?\s*{lesson.lesson_number}\s*\)?(?:\s|:|$)", norm):
        return True
    title_norm = normalize_arabic(re.sub(r"\(?\s*(?:18|19|20)[0-9]{2}.*$", "", lesson.title).strip())
    words = [w for w in title_norm.split() if len(w) >= 3]
    if len(words) >= 3 and norm.startswith(" ".join(words[:3])):
        return True
    return False


def _assign_paragraphs_to_buckets(
    pages: list[CleanedPage],
    structure: ApprovedStructure,
) -> tuple[list[_ParaUnit], dict[int, list[_ParaUnit]], list[_ParaUnit], dict[str, list[_ParaUnit]]]:
    """Route every paragraph into front matter, a lesson bucket, the appendix, or a unit intro.

    Lesson boundaries are hard walls. Buckets are keyed by the lesson's position in
    `structure.lessons` (sorted by pdf_start), because lesson numbers restart in every unit.
    """
    front_paras: list[_ParaUnit] = []
    lesson_paras: dict[int, list[_ParaUnit]] = {i: [] for i in range(len(structure.lessons))}
    appendix_paras: list[_ParaUnit] = []
    unit_intro_paras: dict[str, list[_ParaUnit]] = {u.title: [] for u in structure.units}

    lessons = structure.lessons

    def lesson_for_page(pdf_page: int) -> ApprovedLesson | None:
        if pdf_page < structure.first_lesson_pdf_page:
            return None
        if structure.appendix_pdf_start is not None and pdf_page >= structure.appendix_pdf_start:
            return None
        active = None
        for lsn in lessons:
            if lsn.pdf_start <= pdf_page:
                active = lsn
            else:
                break
        return active

    in_appendix = False
    for page in sorted(pages, key=lambda p: p.pdf_page):
        if not page.clean_text.strip():
            continue
        paras = [p.strip() for p in page.clean_text.split("\n\n") if p.strip()]
        if not paras:
            continue

        if structure.appendix_pdf_start is not None and page.pdf_page >= structure.appendix_pdf_start:
            in_appendix = True
        elif not in_appendix and page.pdf_page > lessons[-1].pdf_start and _APPENDIX_PAGE_RE.match(paras[0]):
            in_appendix = True

        if in_appendix:
            for p in paras:
                appendix_paras.append(_ParaUnit(page.pdf_page, page.printed_page, p))
            continue

        intro_unit = structure.unit_intro_for_page(page.pdf_page)
        if intro_unit is not None:
            for p in paras:
                unit_intro_paras[intro_unit.title].append(_ParaUnit(page.pdf_page, page.printed_page, p))
            continue

        if page.pdf_page < structure.first_lesson_pdf_page:
            for p in paras:
                front_paras.append(_ParaUnit(page.pdf_page, page.printed_page, p))
            continue

        # Check if a new lesson starts mid-page
        current_lsn = lesson_for_page(page.pdf_page)
        current_pos: int | None = None
        prev_lsn = None
        if current_lsn is not None:
            current_pos = lessons.index(current_lsn)
            if current_pos > 0:
                prev_lsn = lessons[current_pos - 1]

        split_idx: int | None = None
        if current_lsn is not None and current_lsn.pdf_start == page.pdf_page and prev_lsn is not None:
            for i, p in enumerate(paras):
                if _matches_lesson_start(p, current_lsn):
                    split_idx = i
                    break

        for i, p in enumerate(paras):
            if current_pos is None:
                front_paras.append(_ParaUnit(page.pdf_page, page.printed_page, p))
                continue
            target_pos = current_pos
            if split_idx is not None and i < split_idx and prev_lsn is not None:
                target_pos = current_pos - 1
            lesson_paras[target_pos].append(_ParaUnit(page.pdf_page, page.printed_page, p))

    return front_paras, lesson_paras, appendix_paras, unit_intro_paras


_BLANK_OR_ANSWER_RE = re.compile(r"\.{4,}|…|\(\s*\)")


# Instruction verbs that open a task line ("اكتب ...", "١. ارسم ...").
_TASK_VERB_RE = re.compile(
    r"^(?:\S{1,4}\s*)?(?:اكتب|ارسم|أرسم|قارن|ارجع|أرجع|وضح|أوضح|اذكر|أذكر|عرف|عرّف|ناقش|أجب|اجب|أكمل|اكمل|"
    r"ضع|رتب|حدد|استخرج|لخص|علل|اشرح|بين|بيّن|ابحث|اجمع|صمم|تتبع|ما\s|من\s|متى|كيف|لماذا|هل)"
)
_ACTIVITY_HEADINGS = ("نشاط", "أنشطة", "تدريب", "تدريبات")


def _is_exercise_line(text: str, section: str | None = None) -> bool:
    """True when a single line inside a questions/activity block is part of the exercise.

    Long lines that read as prose (no question mark, blanks, answer brackets or table)
    are lesson text that OCR placed after the exercise, so they leave the block.
    Activities (نشاط) sit mid-lesson, so there every line must read as a task.
    """
    words = len(text.split())
    if section and section.strip().startswith(_ACTIVITY_HEADINGS):
        return bool(
            _TASK_VERB_RE.match(text)
            or "؟" in text
            or _BLANK_OR_ANSWER_RE.search(text)
            or text.startswith("|")
        )
    if words <= 35 or text.startswith("|"):
        return True
    if "؟" in text or _BLANK_OR_ANSWER_RE.search(text):
        return True
    return bool(_EXERCISE_ITEM_START_RE.match(text)) and words <= 60


def _build_lesson_sections(lesson: ApprovedLesson, paras: list[_ParaUnit]) -> list[_SectionPiece]:
    """Split a lesson's paragraphs by section headings and detect the trailing أسئلة exercise block."""
    sections: list[_SectionPiece] = []
    current_section: str | None = None
    in_exercise = False
    skip_title_next = False

    def append_piece(
        sec: str | None,
        kind: ChunkKind,
        retrievable: bool,
        para: _ParaUnit,
    ) -> None:
        if (
            sections
            and sections[-1].kind == kind
            and sections[-1].section_heading == sec
            and sections[-1].retrievable == retrievable
        ):
            prev = sections[-1]
            sep = "\n" if kind == "exercise" else "\n\n"
            prev.text = f"{prev.text}{sep}{para.text}"
            prev.para_pages.append((para.pdf_page, para.printed_page))
            prev.pdf_page_end = para.pdf_page
            if para.printed_page:
                prev.printed_page_end = para.printed_page
        else:
            sections.append(
                _SectionPiece(
                    section_heading=sec,
                    kind=kind,
                    retrievable=retrievable,
                    pdf_page_start=para.pdf_page,
                    pdf_page_end=para.pdf_page,
                    printed_page_start=para.printed_page,
                    printed_page_end=para.printed_page,
                    text=para.text,
                    para_pages=[(para.pdf_page, para.printed_page)],
                )
            )

    def split_lines(para: _ParaUnit) -> list[_ParaUnit]:
        return [
            _ParaUnit(para.pdf_page, para.printed_page, ln.strip())
            for ln in para.text.split("\n")
            if ln.strip()
        ]

    # A worklist, so exercise paragraphs can be split into lines and classified one by one:
    # OCR often glues an activity line and the lesson prose after it into one paragraph.
    queue: list[_ParaUnit] = list(paras)
    idx = -1
    while idx + 1 < len(queue):
        idx += 1
        para = queue[idx]
        text = para.text.strip()
        if not text:
            continue

        # Skip redundant "الدرس X :" and immediate duplicate lesson title line
        if _LESSON_HEADING_RE.match(text):
            label = _clean_heading_label(text)
            if len(label.split()) <= 3:
                skip_title_next = True
            continue
        if skip_title_next:
            skip_title_next = False
            if normalize_arabic(_clean_heading_label(text)) == normalize_arabic(lesson.title) or (
                len(text.split()) <= 10 and _matches_lesson_start(text, lesson)
            ):
                continue

        if _UNIT_HEADING_RE.match(text):
            continue

        # Detect "أسئلة" block at end of lesson -> kind='exercise', retrievable=False
        if _EXERCISE_HEADING_RE.match(text):
            in_exercise = True
            current_section = _clean_heading_label(text)
            if "\n" in text:
                first, *rest = split_lines(para)
                queue[idx + 1 : idx + 1] = rest
                text = first.text
                para = first
            if len(text.split()) > 5:
                append_piece(current_section, "exercise", False, para)
            continue

        if in_exercise:
            if "\n" in text:
                queue[idx : idx + 1] = split_lines(para)
                idx -= 1
                continue
            if _is_exercise_line(text, current_section):
                append_piece(current_section or "أسئلة", "exercise", False, para)
                continue
            # Long non-list prose (e.g. archival document page after أسئلة) returns to retrievable text
            in_exercise = False
            current_section = None

        sec_label = _is_section_heading(text)
        if sec_label is not None:
            current_section = sec_label
            continue

        kind: ChunkKind = "text"
        if _DEFINITION_RE.match(text):
            kind = "definition"
        elif _WORKED_EXAMPLE_RE.match(text):
            kind = "worked_example"

        append_piece(current_section, kind, True, para)

    return sections


def _make_chunk(
    index: int,
    unit: str | None,
    lesson_number: int | None,
    lesson_title: str | None,
    heading_path: str | None,
    pdf_page_start: int,
    pdf_page_end: int,
    printed_page: str | None,
    kind: ChunkKind,
    retrievable: bool,
    content: str,
) -> TextChunk:
    cleaned = content.strip()
    lesson_label = (
        f"الدرس {lesson_number}: {lesson_title}"
        if lesson_number is not None and lesson_title
        else None
    )
    return TextChunk(
        chunk_index=index,
        unit=unit,
        lesson_number=lesson_number,
        lesson_title=lesson_title,
        lesson=lesson_label,
        heading_path=heading_path,
        pdf_page_start=pdf_page_start,
        pdf_page_end=pdf_page_end,
        printed_page=printed_page,
        kind=kind,
        retrievable=retrievable,
        content=cleaned,
        content_norm=normalize_arabic(cleaned),
        word_count=_word_count(cleaned),
        char_count=len(cleaned),
        content_hash=hashlib.sha256(cleaned.encode("utf-8")).hexdigest(),
    )


def _format_heading_path(lesson_title: str | None, section_heading: str | None, fallback: str | None = None) -> str | None:
    if lesson_title and section_heading:
        return f"{lesson_title} > {section_heading}"
    if lesson_title:
        return lesson_title
    return section_heading or fallback


def _chunk_non_lesson_paras(
    paras: list[_ParaUnit],
    kind: Literal["front_matter", "appendix"],
    heading_label: str,
    start_index: int,
    target_max_words: int,
    unit: str | None = None,
) -> list[TextChunk]:
    if not paras:
        return []
    chunks: list[TextChunk] = []
    buf_texts: list[str] = []
    buf_words = 0
    pdf_start: int | None = None
    pdf_end: int | None = None
    pr_start: str | None = None
    pr_end: str | None = None

    def flush() -> None:
        nonlocal buf_texts, buf_words, pdf_start, pdf_end, pr_start, pr_end
        if not buf_texts or pdf_start is None or pdf_end is None:
            return
        chunks.append(
            _make_chunk(
                index=start_index + len(chunks),
                unit=unit,
                lesson_number=None,
                lesson_title=None,
                heading_path=heading_label,
                pdf_page_start=pdf_start,
                pdf_page_end=pdf_end,
                printed_page=_format_printed_page(pr_start, pr_end),
                kind=kind,
                retrievable=False,
                content="\n\n".join(buf_texts),
            )
        )
        buf_texts = []
        buf_words = 0
        pdf_start = None
        pdf_end = None
        pr_start = None
        pr_end = None

    for para in paras:
        for piece in _split_long_text(para.text, target_max_words):
            pw = _word_count(piece)
            if buf_texts and buf_words + pw > target_max_words:
                flush()
            if not buf_texts:
                pdf_start = para.pdf_page
                pr_start = para.printed_page
            buf_texts.append(piece)
            buf_words += pw
            pdf_end = para.pdf_page
            if para.printed_page:
                pr_end = para.printed_page

    flush()
    return chunks


def _apply_structure_page_numbers(pages: list[CleanedPage], structure: ApprovedStructure) -> list[CleanedPage]:
    """Label pages with printed = pdf - pdf_offset from the approved structure.

    The offset was verified by a human for the whole book, while the per-page number read
    from OCR text can be missing or wrong (a year or figure number picked up as the folio).
    Pages before the offset (cover, TOC) keep whatever was detected.
    """
    if structure.pdf_offset <= 0:
        return pages
    return [
        replace(page, printed_page=str(page.pdf_page - structure.pdf_offset))
        if page.pdf_page > structure.pdf_offset
        else page
        for page in pages
    ]


def chunk_pages_with_structure(
    pages: list[CleanedPage],
    structure: ApprovedStructure,
    target_min_words: int = 300,
    target_max_words: int = 550,
    overlap_ratio: float = 0.12,
) -> list[TextChunk]:
    """Chunk cleaned pages using approved structure (hard lesson walls, section splits, size 300-600)."""
    pages = _apply_structure_page_numbers(pages, structure)
    front_paras, lesson_paras, appendix_paras, unit_intro_paras = _assign_paragraphs_to_buckets(pages, structure)
    chunks: list[TextChunk] = []

    # 1. Front matter (before first lesson)
    chunks.extend(
        _chunk_non_lesson_paras(
            front_paras,
            kind="front_matter",
            heading_label="مقدمة الكتاب",
            start_index=len(chunks),
            target_max_words=target_max_words,
        )
    )

    # 2. Each lesson strictly isolated (hard wall)
    emitted_unit_intros: set[str] = set()
    for lesson_pos, lesson in enumerate(structure.lessons):
        # Unit intro (cover, objectives, تمهيد) goes right before the unit's first lesson.
        if lesson.unit and lesson.unit not in emitted_unit_intros:
            emitted_unit_intros.add(lesson.unit)
            chunks.extend(
                _chunk_non_lesson_paras(
                    unit_intro_paras.get(lesson.unit) or [],
                    kind="front_matter",
                    heading_label=lesson.unit,
                    start_index=len(chunks),
                    target_max_words=target_max_words,
                    unit=lesson.unit,
                )
            )
        paras = lesson_paras.get(lesson_pos) or []
        if not paras:
            continue
        sections = _build_lesson_sections(lesson, paras)

        buf_texts: list[str] = []
        buf_words = 0
        buf_start_section: str | None = None
        buf_last_section: str | None = None
        buf_pdf_start: int | None = None
        buf_pdf_end: int | None = None
        buf_pr_start: str | None = None
        buf_pr_end: str | None = None

        def flush_lesson_text(with_overlap: bool, next_section: str | None = None) -> None:
            nonlocal buf_texts, buf_words, buf_start_section, buf_last_section
            nonlocal buf_pdf_start, buf_pdf_end, buf_pr_start, buf_pr_end
            if not buf_texts or buf_pdf_start is None or buf_pdf_end is None:
                buf_texts = []
                buf_words = 0
                return
            joined = "\n\n".join(buf_texts).strip()
            overlap_text = ""
            if with_overlap:
                ov_words = max(25, min(75, int(_word_count(joined) * overlap_ratio)))
                overlap_text = _tail_overlap_text(joined, ov_words)

            chunks.append(
                _make_chunk(
                    index=len(chunks),
                    unit=lesson.unit,
                    lesson_number=lesson.lesson_number,
                    lesson_title=lesson.title,
                    heading_path=_format_heading_path(lesson.title, buf_start_section),
                    pdf_page_start=buf_pdf_start,
                    pdf_page_end=buf_pdf_end,
                    printed_page=_format_printed_page(buf_pr_start, buf_pr_end),
                    kind="text",
                    retrievable=True,
                    content=joined,
                )
            )
            prev_pdf_end = buf_pdf_end
            prev_pr_end = buf_pr_end
            prev_sec = buf_last_section
            buf_texts = []
            buf_words = 0
            buf_start_section = None
            buf_last_section = None
            buf_pdf_start = None
            buf_pdf_end = None
            buf_pr_start = None
            buf_pr_end = None

            if overlap_text:
                buf_texts = [overlap_text]
                buf_words = _word_count(overlap_text)
                buf_start_section = next_section if next_section is not None else prev_sec
                buf_last_section = buf_start_section
                buf_pdf_start = prev_pdf_end
                buf_pdf_end = prev_pdf_end
                buf_pr_start = prev_pr_end
                buf_pr_end = prev_pr_end

        for sec in sections:
            # Non-text blocks (exercise / definition / worked_example) stay separate & intact
            if sec.kind != "text":
                flush_lesson_text(with_overlap=False)
                parts = (
                    [sec.text]
                    if sec.kind in ("definition", "worked_example") and _word_count(sec.text) <= 800
                    else _split_long_text(sec.text, target_max_words)
                )
                for part in parts:
                    chunks.append(
                        _make_chunk(
                            index=len(chunks),
                            unit=lesson.unit,
                            lesson_number=lesson.lesson_number,
                            lesson_title=lesson.title,
                            heading_path=_format_heading_path(lesson.title, sec.section_heading),
                            pdf_page_start=sec.pdf_page_start,
                            pdf_page_end=sec.pdf_page_end,
                            printed_page=_format_printed_page(sec.printed_page_start, sec.printed_page_end),
                            kind=sec.kind,
                            retrievable=sec.retrievable,
                            content=part,
                        )
                    )
                continue

            # Inside lesson: split by section heading (flush if buffer already >= target_min_words)
            if buf_texts and sec.section_heading != buf_last_section and buf_words >= target_min_words:
                flush_lesson_text(with_overlap=False)

            sub_paras = [p.strip() for p in sec.text.split("\n\n") if p.strip()]
            # Per-paragraph pages; fall back to the section range if they don't line up.
            if len(sec.para_pages) == len(sub_paras):
                page_of = sec.para_pages
            else:
                page_of = [(sec.pdf_page_start, sec.printed_page_start)] * len(sub_paras)
                if page_of:
                    page_of[-1] = (sec.pdf_page_end, sec.printed_page_end)
            first_of_sec = True
            for sub_p, (p_pdf, p_printed) in zip(sub_paras, page_of):
                for piece in _split_long_text(sub_p, target_max_words):
                    if first_of_sec and sec.section_heading and not piece.startswith(sec.section_heading):
                        piece = f"{sec.section_heading}:\n{piece}"
                    first_of_sec = False
                    pw = _word_count(piece)

                    if buf_texts and (buf_words + pw > target_max_words):
                        flush_lesson_text(with_overlap=True, next_section=sec.section_heading)

                    if not buf_texts:
                        buf_start_section = sec.section_heading
                        buf_pdf_start = p_pdf
                        buf_pr_start = p_printed

                    buf_texts.append(piece)
                    buf_words += pw
                    buf_last_section = sec.section_heading
                    buf_pdf_end = p_pdf
                    if p_printed:
                        buf_pr_end = p_printed

        flush_lesson_text(with_overlap=False)

    # 3. Appendix (after last lesson)
    chunks.extend(
        _chunk_non_lesson_paras(
            appendix_paras,
            kind="appendix",
            heading_label="ملاحق الكتاب",
            start_index=len(chunks),
            target_max_words=target_max_words,
        )
    )

    return chunks


def chunk_book(
    book: BookSpec,
    page_spec: str | None = None,
    structure_path: Path | None = None,
    target_min_words: int = 300,
    target_max_words: int = 550,
    overlap_ratio: float = 0.12,
) -> list[TextChunk]:
    """Chunk cleaned pages strictly using an approved structure file."""
    effective_structure_path = structure_path or structure_approved_path(book)
    structure = load_approved_structure(book, structure_path=effective_structure_path)
    manifest, cleaned_pages = load_cleaned_pages(book, page_spec=page_spec)

    chunks = chunk_pages_with_structure(
        cleaned_pages,
        structure=structure,
        target_min_words=target_min_words,
        target_max_words=target_max_words,
        overlap_ratio=overlap_ratio,
    )

    out_dir = chunks_output_dir(book)
    out_dir.mkdir(parents=True, exist_ok=True)
    payload = {
        "subject_id": book.subject_id,
        "book_id": book.book_id,
        "book_title": book.title,
        "book_slug": book.slug,
        "structure_file": str(effective_structure_path),
        "ocr_model": manifest.get("ocr_model"),
        "page_spec": page_spec or manifest.get("page_spec"),
        "chunk_count": len(chunks),
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "chunks": [asdict(c) for c in chunks],
    }
    (out_dir / "chunks.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return chunks


def load_chunks(book: BookSpec) -> tuple[dict, list[TextChunk]]:
    chunks_path = chunks_output_dir(book) / "chunks.json"
    if not chunks_path.is_file():
        raise FileNotFoundError(
            f"No chunks found at {chunks_path}. Run `chunk` first."
        )
    payload = json.loads(chunks_path.read_text(encoding="utf-8"))
    chunks: list[TextChunk] = []
    for c in payload.get("chunks", []):
        c.setdefault("lesson_number", None)
        c.setdefault("lesson_title", None)
        c.setdefault("retrievable", c.get("kind") not in ("exercise", "front_matter", "appendix"))
        chunks.append(TextChunk(**c))
    return payload, chunks
