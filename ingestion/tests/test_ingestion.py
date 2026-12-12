"""Unit tests for murshid_ingest (normalization, cleaning, structuring, chunking, reporting)."""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

INGESTION_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = INGESTION_DIR.parent
if str(INGESTION_DIR) not in sys.path:
    sys.path.insert(0, str(INGESTION_DIR))

from murshid_ingest.books import load_books, resolve_local_pdf
from murshid_ingest.chunk import (
    ApprovedLesson,
    ApprovedStructure,
    ApprovedUnit,
    _matches_lesson_start,
    chunk_pages_with_structure,
)
from murshid_ingest.clean import CleanedPage, clean_page_text
from murshid_ingest.extract import detect_printed_page, parse_page_range
from murshid_ingest.normalize_ar import normalize_arabic
from murshid_ingest.report import find_date_number_chunks, find_suspicious_chunks
from murshid_ingest.structure import structure_pages


class NormalizeArabicVectorTests(unittest.TestCase):
    def test_matches_shared_test_vectors(self) -> None:
        vectors_path = REPO_ROOT / "docs" / "normalize-ar-tests.json"
        vectors = json.loads(vectors_path.read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(vectors), 15)
        for item in vectors:
            with self.subTest(name=item["name"]):
                self.assertEqual(normalize_arabic(item["input"]), item["expected"])


class BooksAndExtractHelpersTests(unittest.TestCase):
    def test_load_history_book(self) -> None:
        books = load_books(subject_id="history")
        self.assertEqual(len(books), 1)
        self.assertEqual(books[0].subject_id, "history")
        self.assertEqual(books[0].slug, "history-b1")
        pdf = resolve_local_pdf(books[0], subject_book_count=1)
        self.assertIsNotNone(pdf)

    def test_parse_page_range(self) -> None:
        self.assertEqual(parse_page_range("30-32", 275), [30, 31, 32])
        self.assertEqual(parse_page_range("1-2,5", 10), [1, 2, 5])
        with self.assertRaises(ValueError):
            parse_page_range("40-30", 275)

    def test_detect_printed_page(self) -> None:
        self.assertEqual(detect_printed_page("نص الدرس\n\nالتاريخ للصف الثالث ٢٢"), ("22", "٢٢"))
        self.assertEqual(detect_printed_page("نص\nالتاريخ للصف الثالث [٢٤]"), ("24", "٢٤"))
        self.assertEqual(detect_printed_page("نص\nالتاريخ للصف الثالث | ٢٦"), ("26", "٢٦"))
        self.assertEqual(detect_printed_page("نص\n٤٥ التاريخ للصف الثالث"), ("45", "٤٥"))
        self.assertEqual(detect_printed_page("عام ١٨٨٣م"), (None, None))


class CleanStructureChunkReportTests(unittest.TestCase):
    def test_clean_preserves_dates_and_unclear_markers(self) -> None:
        raw = (
            "التاريخ للصف الثالث ٢٣\n\n"
            "غادرت الحملة في ٢٧ / سبتمبر ١٨٨٣م\n"
            "وتسكنه [غير واضح] قبيلتا الجوامعة.\n\n"
            "[صورة]\n\n"
            "التاريخ للصف الثالث [صورة] ٢٥"
        )
        cleaned = clean_page_text(raw, printed_page="25")
        self.assertIn("٢٧ / سبتمبر ١٨٨٣م", cleaned)
        self.assertIn("[غير واضح]", cleaned)
        self.assertNotIn("[صورة]", cleaned)
        self.assertNotIn("التاريخ للصف الثالث", cleaned)

    def test_clean_keeps_wrapped_list_item_colon_together(self) -> None:
        raw = (
            "أسئلة :\n"
            "١. اكتب كلمة (صواب) أمام العبارة الصحيحة وكلمة (خطأ) أمام العبارة\n"
            "غير الصحيحة فيما يلي :\n"
            "أ. بدأ تدخل بريطانيا في شئون السودان (   )"
        )
        cleaned = clean_page_text(raw)
        self.assertIn(
            "١. اكتب كلمة (صواب) أمام العبارة الصحيحة وكلمة (خطأ) أمام العبارة غير الصحيحة فيما يلي :",
            cleaned,
        )

    def test_structure_classifies_exercise_and_text(self) -> None:
        blocks = structure_pages([_page(33, "25", _LESSON5_TAIL), _page(34, "26", _LESSON6_START)])
        kinds = {b.kind for b in blocks}
        self.assertIn("exercise", kinds)
        self.assertIn("text", kinds)

    def test_chunk_respects_lesson_wall_and_marks_exercises_unretrievable(self) -> None:
        structure = _structure(
            [
                ApprovedLesson("الوحدة الأولى", 5, "حملة هكس باشا", 25, 33),
                ApprovedLesson("الوحدة الأولى", 6, "الثورة المهدية في شرق السودان", 26, 34),
            ]
        )
        pages = [_page(33, "25", _LESSON5_TAIL), _page(34, "26", _LESSON6_START)]
        chunks = chunk_pages_with_structure(pages, structure, target_min_words=80, target_max_words=200)

        self.assertGreaterEqual(len(chunks), 3)
        lesson6 = [c for c in chunks if c.lesson_number == 6]
        self.assertTrue(lesson6)
        for ch in lesson6:
            self.assertGreaterEqual(ch.pdf_page_start, 34)
            self.assertNotIn("دارفور", ch.content)

        exercises = [c for c in chunks if c.kind == "exercise"]
        self.assertTrue(exercises)
        self.assertTrue(all(not c.retrievable for c in exercises))
        self.assertTrue(all(c.lesson_number == 5 for c in exercises))

        flagged_nums = find_date_number_chunks(chunks)
        self.assertTrue(any("١٨٨٣م" in i.dates_found or "١٨٨٤م" in i.dates_found for i in flagged_nums))

    def test_lessons_with_same_number_in_different_units_stay_separate(self) -> None:
        # Lesson numbers restart in every unit; buckets must not merge them.
        structure = _structure(
            [
                ApprovedLesson("الوحدة الأولى", 1, "الثورة المهدية", 6, 14),
                ApprovedLesson("الوحدة الثانية", 1, "اتفاقية الحكم الثنائي", 58, 66),
            ]
        )
        pages = [
            _page(14, "6", " ".join(["قامت الثورة المهدية في السودان."] * 20)),
            _page(66, "58", " ".join(["وُقعت اتفاقية الحكم الثنائي عام ١٨٩٩م."] * 20)),
        ]
        chunks = chunk_pages_with_structure(pages, structure, target_min_words=50, target_max_words=200)
        unit1 = [c for c in chunks if c.unit == "الوحدة الأولى"]
        unit2 = [c for c in chunks if c.unit == "الوحدة الثانية"]
        self.assertTrue(unit1 and unit2)
        self.assertTrue(all("اتفاقية" not in c.content for c in unit1))
        self.assertTrue(all("المهدية" not in c.content for c in unit2))

    def test_lesson_twelve_heading_does_not_match_lesson_two(self) -> None:
        lesson2 = ApprovedLesson(None, 2, "عنوان", None, 10)
        self.assertTrue(_matches_lesson_start("الدرس الثاني :", lesson2))
        self.assertFalse(_matches_lesson_start("الدرس الثاني عشر :", lesson2))

    def test_unit_intro_pages_become_non_retrievable_front_matter(self) -> None:
        unit2 = "الوحدة الثانية: الحكم الثنائي"
        structure = _structure(
            [
                ApprovedLesson("الوحدة الأولى", 11, "نظام الحكم", 49, 57),
                ApprovedLesson(unit2, 1, "اتفاقية الحكم الثنائي", 58, 66),
            ],
            units=(ApprovedUnit("الوحدة الأولى", 9), ApprovedUnit(unit2, 64)),
        )
        pages = [
            _page(63, "55", " ".join(["نص الدرس الحادي عشر عن الإدارة."] * 20)),
            _page(65, "57", "يتوقع من الطالب بعد نهاية هذه الوحدة أن:\n\n١. يعرف فترة الحكم الثنائي."),
            _page(66, "58", " ".join(["وُقعت اتفاقية الحكم الثنائي عام ١٨٩٩م."] * 20)),
        ]
        chunks = chunk_pages_with_structure(pages, structure, target_min_words=50, target_max_words=200)
        intro = [c for c in chunks if c.pdf_page_start == 65]
        self.assertEqual(len(intro), 1)
        self.assertEqual(intro[0].kind, "front_matter")
        self.assertFalse(intro[0].retrievable)
        self.assertEqual(intro[0].unit, unit2)
        lesson11 = [c for c in chunks if c.lesson_number == 11]
        self.assertTrue(all("يتوقع" not in c.content for c in lesson11))

    def test_digit_lesson_heading_matches(self) -> None:
        lesson11 = ApprovedLesson(None, 11, "ثورة عرب فلسطين", 235, 243)
        self.assertTrue(_matches_lesson_start("الدرس (11)", lesson11))
        self.assertTrue(_matches_lesson_start("الدرس ١١ :", lesson11))

    def test_exercise_table_stays_in_exercise_chunk(self) -> None:
        structure = _structure([ApprovedLesson(None, 10, "سياسة دولة المهدية الخارجية", 44, 52)])
        table = "| الإجابة | القائمة |\n| --- | --- |\n" + "\n".join(f"| | بند رقم {i} في الجدول |" for i in range(12))
        text = (
            " ".join(["قامت السياسة الخارجية على مبادئ واضحة."] * 20)
            + "\n\nأسئلة :\n\n١. ما المبادئ التي قامت عليها السياسة الخارجية ؟\n\n"
            + table
        )
        chunks = chunk_pages_with_structure([_page(55, "47", text)], structure, target_min_words=50)
        table_chunks = [c for c in chunks if "القائمة" in c.content]
        self.assertTrue(table_chunks)
        self.assertTrue(all(c.kind == "exercise" and not c.retrievable for c in table_chunks))

    def test_suspicious_detection_flags_unclear_and_short(self) -> None:
        structure = _structure([ApprovedLesson(None, 1, "درس تجريبي", 23, 31)])
        pages = [_page(31, "23", "نص قصير [غير واضح] جداً.")]
        chunks = chunk_pages_with_structure(pages, structure)
        suspicious = find_suspicious_chunks(chunks)
        self.assertEqual(len(suspicious), 1)
        joined_reasons = " ".join(suspicious[0].reasons)
        self.assertIn("[غير واضح]", joined_reasons)
        self.assertIn("very short", joined_reasons)


_LESSON5_TAIL = (
    "ضم دارفور يناير ١٨٨٤م:\n\n"
    + " ".join(["نص تاريخي مهم عن دارفور عام ١٨٨٤م."] * 25)
    + "\n\nأسئلة :\n\n١. اكتب كلمة صواب أو خطأ.\n\n٢. اشرح النتائج."
)
_LESSON6_START = (
    "الدرس السادس :\n\n"
    "الثورة المهدية في شرق السودان :\n\n"
    + " ".join(["بدأ عثمان دقنة والشيخ الطاهر في أغسطس ١٨٨٣م."] * 25)
)


def _page(pdf_page: int, printed_page: str, text: str) -> CleanedPage:
    return CleanedPage(
        pdf_page=pdf_page,
        printed_page=printed_page,
        source="ocr",
        ocr_model="test-model",
        clean_text=text,
        unclear_count=text.count("[غير واضح]"),
        raw_chars=len(text),
        clean_chars=len(text),
    )


def _structure(lessons: list[ApprovedLesson], units: tuple = ()) -> ApprovedStructure:
    return ApprovedStructure(
        subject_id="history",
        book_slug="history-b1",
        book_title="كتاب التاريخ",
        pdf_offset=8,
        first_lesson_pdf_page=min(l.pdf_start for l in lessons),
        appendix_pdf_start=None,
        lessons=sorted(lessons, key=lambda l: l.pdf_start),
        units=units,
    )


def test_blocked_reason_detects_recitation_and_prompt_block():
    from types import SimpleNamespace

    from murshid_ingest.ocr import blocked_reason

    recitation = SimpleNamespace(
        prompt_feedback=None,
        candidates=[SimpleNamespace(finish_reason=SimpleNamespace(name="RECITATION"))],
    )
    assert blocked_reason(recitation) == "RECITATION"

    prompt_blocked = SimpleNamespace(
        prompt_feedback=SimpleNamespace(block_reason=SimpleNamespace(name="SAFETY")),
        candidates=[],
    )
    assert blocked_reason(prompt_blocked) == "SAFETY"

    normal_stop = SimpleNamespace(
        prompt_feedback=None,
        candidates=[SimpleNamespace(finish_reason=SimpleNamespace(name="STOP"))],
    )
    assert blocked_reason(normal_stop) is None


def test_exercise_item_regex_covers_textbook_numbering_styles():
    from murshid_ingest.chunk import _EXERCISE_ITEM_START_RE, _LIST_ITEM_START_RE

    for item in ["1 - ما الأسباب ؟", "۱. أشرح العبارة", "( أ ) معاهدة سيفرز", "(ب) معاهدة لوزان", "٣/ حزب", "١. اكتب"]:
        assert _EXERCISE_ITEM_START_RE.match(item), item
    # Plain prose must not look like a question item.
    assert not _EXERCISE_ITEM_START_RE.match("الجمعية التشريعية دخلت الحكومتان في مفاوضات")
    # The heading-detection regex stays narrow so "(٤) سياسة فرق تسد:" remains a section heading.
    assert not _LIST_ITEM_START_RE.match("(٤) سياسة فرق تسد:")


def test_activity_block_releases_lesson_prose_glued_by_ocr():
    from murshid_ingest.chunk import _is_exercise_line

    # Inside an activity, only task-like lines belong to the exercise.
    assert _is_exercise_line("اكتب مقالاً عن الحركة الوطنية السودانية .", "نشاط")
    assert _is_exercise_line("١. ارجع إلى نص اتفاقية سايكس بيكو", "نشاط")
    assert not _is_exercise_line("تتميز حركات التحرر العربية بمجموعة من السمات المشتركة بينها :", "نشاط")
    # End-of-lesson questions stay lenient for short items, strict for long prose.
    assert _is_exercise_line("ب. تنتمي أسرة محمد أحمد لقبيلة الدناقلة . ( )", "أسئلة")
    long_prose = "وبعد انتهاء الحرب تداعت الدول الأوربية إلى فرساي " * 8
    assert not _is_exercise_line("٢. " + long_prose, "أسئلة")


def test_printed_pages_follow_approved_offset_not_ocr_guess():
    from murshid_ingest.chunk import ApprovedLesson, _apply_structure_page_numbers

    lesson = ApprovedLesson(
        unit="الوحدة الأولى", lesson_number=1, title="الثورة", printed_start=6, pdf_start=14
    )
    pages = [_page(5, None, "غلاف"), _page(15, "6", "نص"), _page(23, "17", "نص")]
    fixed = _apply_structure_page_numbers(pages, _structure([lesson]))
    assert [p.printed_page for p in fixed] == [None, "7", "15"]


def test_split_section_chunks_cite_the_pages_they_cover():
    from murshid_ingest.chunk import ApprovedLesson, chunk_pages_with_structure

    lesson = ApprovedLesson("الوحدة الأولى", 7, "تحرير الخرطوم", 28, 36)
    para = " ".join(["تطورت الأحداث في السودان بعد هزيمة هكس ومقتله"] * 14)  # ~112 words
    pages = [
        _page(36, "28", "الدرس السابع : تحرير الخرطوم\n\nسياسة إخلاء السودان :\n\n" + para + "\n\n" + para),
        _page(37, "29", para + "\n\n" + para),
        _page(38, "30", para + "\n\nوتمكنوا من تحرير الخرطوم وقتل غردون في ٢٦ يناير ١٨٨٥م ."),
    ]
    chunks = chunk_pages_with_structure(pages, _structure([lesson]), target_min_words=200, target_max_words=300)
    text_chunks = [c for c in chunks if c.kind == "text"]
    assert len(text_chunks) >= 2
    # The first chunk must not claim the whole section; later chunks must start before its end.
    assert text_chunks[0].pdf_page_end < 38
    khartoum = next(c for c in text_chunks if "قتل غردون" in c.content)
    assert khartoum.pdf_page_start <= 38 <= khartoum.pdf_page_end
    assert text_chunks[1].pdf_page_start < 38


def test_list_introducer_is_not_a_section_heading():
    from murshid_ingest.chunk import _is_section_heading

    assert _is_section_heading("تهدف إلى الآتي :") is None
    assert _is_section_heading("وتضمن الكتاب الأبيض المقترحات التالية :") is None
    assert _is_section_heading("سياسة إخلاء السودان :") == "سياسة إخلاء السودان"


if __name__ == "__main__":
    unittest.main()
