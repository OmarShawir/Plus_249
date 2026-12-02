#!/usr/bin/env python3
"""Standalone PDF feasibility probe for Murshid (Phase 0).

Inspects a PDF's native text layer using PyMuPDF and pdfplumber, optionally runs
Tesseract OCR (Arabic `ara`) on scanned pages, saves per-page extracted text,
and writes a Markdown feasibility report (`probe_report.md`) with a clear verdict:
GOOD_TEXT_LAYER, NEEDS_OCR, or POOR.

No network calls, no secrets, and no dependency on the rest of the project.
"""

from __future__ import annotations

import argparse
import io
import re
import shutil
import statistics
import subprocess
import sys
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable

# Ensure UTF-8 output on terminals with non-UTF-8 defaults
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

# Unicode character ranges for Arabic/extraction diagnostics
CID_TOKEN_RE = re.compile(r"\(cid:\d+\)")
ARABIC_STD_RE = re.compile(r"[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]")
ARABIC_PRESENTATION_RE = re.compile(r"[\uFB50-\uFDFF\uFE70-\uFEFF]")
PUA_OR_REPLACEMENT_RE = re.compile(r"[\uE000-\uF8FF\uFFFD]")
REVERSED_TAA_MARBUTA_RE = re.compile(r"(?<![\u0621-\u064A])\u0629(?=[\u0621-\u064A])")
ASCII_DIGIT_RE = re.compile(r"[0-9]")
ARABIC_DIGIT_RE = re.compile(r"[\u0660-\u0669\u06F0-\u06F9]")
FORMULA_HINT_RE = re.compile(
    r"(?:[=+\-×÷±≤≥≠≈√°→↔⇌]|"
    r"\b[A-Z][a-z]?(?:[₀-₉0-9]+|[A-Z][a-z]?)*\b|"
    r"[₀-₉⁰-⁹])"
)


@dataclass
class PageMetrics:
    page_num: int  # 1-based physical page index
    pymupdf_text: str
    pdfplumber_text: str
    pymupdf_chars: int
    pymupdf_non_ws: int
    pdfplumber_chars: int
    pdfplumber_non_ws: int
    scanned: bool
    pdfplumber_tables: int
    arabic_chars: int
    presentation_forms: int
    garbage_chars: int
    cid_tokens: int
    reversed_taa_marbuta: int
    ascii_digits: int
    arabic_digits: int
    formula_hits: int
    ocr_text: str = ""
    ocr_chars: int = 0
    ocr_non_ws: int = 0


@dataclass
class ProbeSummary:
    pdf_path: Path
    total_pdf_pages: int
    probed_pages: list[int]
    min_chars_threshold: int
    pages: list[PageMetrics] = field(default_factory=list)
    verdict: str = "POOR"
    verdict_reasons: list[str] = field(default_factory=list)
    ocr_requested: bool = False
    ocr_ran: bool = False
    ocr_note: str = ""


def parse_page_range(spec: str, total_pages: int) -> list[int]:
    """Parse a 1-based page range like '1-10', '5', or '1-3,7,9-10'."""
    if total_pages <= 0:
        return []

    pages: set[int] = set()
    for part in spec.split(","):
        token = part.strip()
        if not token:
            continue
        if "-" in token:
            pieces = token.split("-", 1)
            start = int(pieces[0].strip())
            end = int(pieces[1].strip())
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
        raise ValueError(
            f"No valid pages in '{spec}' for PDF with {total_pages} pages."
        )
    return result


def non_ws_len(text: str) -> int:
    return len(re.sub(r"\s+", "", text))


def check_tesseract_arabic() -> tuple[bool, str]:
    """Check whether pytesseract, tesseract binary, and Arabic ('ara') data exist."""
    try:
        import pytesseract  # noqa: F401
    except ImportError:
        return False, "Python package 'pytesseract' is not installed."

    try:
        from PIL import Image  # noqa: F401
    except ImportError:
        return False, "Python package 'Pillow' is not installed."

    tesseract_bin = shutil.which("tesseract")
    if not tesseract_bin:
        return False, "System binary 'tesseract' was not found in PATH."

    try:
        proc = subprocess.run(
            [tesseract_bin, "--list-langs"],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        langs_output = f"{proc.stdout}\n{proc.stderr}"
        langs = {line.strip() for line in langs_output.splitlines() if line.strip()}
        if "ara" not in langs:
            return (
                False,
                "Tesseract is installed, but the Arabic language pack ('ara') is missing.",
            )
    except Exception as exc:
        return False, f"Failed to inspect Tesseract languages: {exc}"

    return True, "Tesseract with Arabic ('ara') is available."


def print_tesseract_install_guidance(reason: str) -> None:
    print(f"[OCR unavailable] {reason}", file=sys.stderr)
    print(
        "Install Tesseract with Arabic support to use --ocr:\n"
        "  - Ubuntu/Debian : sudo apt update && sudo apt install -y tesseract-ocr tesseract-ocr-ara\n"
        "  - Arch/Manjaro  : sudo pacman -S tesseract tesseract-data-ara\n"
        "  - macOS (Homebrew): brew install tesseract tesseract-lang\n"
        "  - Windows       : Install Tesseract from UB Mannheim and select Arabic (ara) script data\n"
        "  - Python deps   : pip install -r ingestion/requirements.txt",
        file=sys.stderr,
    )


def analyze_text_quality(text: str) -> dict[str, int]:
    cid_tokens = len(CID_TOKEN_RE.findall(text))
    text_no_cid = CID_TOKEN_RE.sub("", text)
    return {
        "arabic_chars": len(ARABIC_STD_RE.findall(text_no_cid)),
        "presentation_forms": len(ARABIC_PRESENTATION_RE.findall(text_no_cid)),
        "garbage_chars": len(PUA_OR_REPLACEMENT_RE.findall(text_no_cid)),
        "cid_tokens": cid_tokens,
        "reversed_taa_marbuta": len(REVERSED_TAA_MARBUTA_RE.findall(text_no_cid)),
        "ascii_digits": len(ASCII_DIGIT_RE.findall(text_no_cid)),
        "arabic_digits": len(ARABIC_DIGIT_RE.findall(text_no_cid)),
        "formula_hits": len(FORMULA_HINT_RE.findall(text_no_cid)),
    }


def evaluate_verdict(pages: list[PageMetrics]) -> tuple[str, list[str]]:
    """Classify book extraction feasibility as GOOD_TEXT_LAYER, NEEDS_OCR, or POOR."""
    if not pages:
        return "POOR", ["No pages were probed."]

    total = len(pages)
    scanned_count = sum(1 for p in pages if p.scanned)
    text_pages = [p for p in pages if not p.scanned]
    native_ratio = len(text_pages) / total

    total_chars = sum(max(p.pymupdf_non_ws, p.pdfplumber_non_ws) for p in pages)
    total_arabic = sum(p.arabic_chars for p in pages)
    total_pres = sum(p.presentation_forms for p in pages)
    total_garbage = sum(p.garbage_chars for p in pages)
    total_cid = sum(p.cid_tokens for p in pages)
    total_rev_taa = sum(p.reversed_taa_marbuta for p in pages)

    reasons: list[str] = []

    if scanned_count == total:
        reasons.append(
            f"All {total} probed pages have little or no native text layer (scanned PDF)."
        )
        return "NEEDS_OCR", reasons

    if native_ratio < 0.5:
        reasons.append(
            f"Only {len(text_pages)}/{total} probed pages ({native_ratio:.0%}) have a native text layer."
        )
        return "NEEDS_OCR", reasons

    # Text layer exists on >= 50% of probed pages; check encoding/readability quality
    pres_ratio = total_pres / max(total_arabic + total_pres, 1)
    garbage_ratio = total_garbage / max(total_chars, 1)

    if total_cid > 5 or garbage_ratio > 0.05:
        reasons.append(
            f"Broken font/Unicode mappings detected ({total_cid} `(cid:...)` tokens, {garbage_ratio:.1%} replacement/PUA chars)."
        )
        return "POOR", reasons

    if pres_ratio > 0.25:
        reasons.append(
            f"High Arabic Presentation Forms ratio ({pres_ratio:.1%}); glyphs may be visually/reverse ordered."
        )
        return "POOR", reasons

    if total_rev_taa >= 3:
        reasons.append(
            f"Detected {total_rev_taa} word-initial taa-marbuta ('ة') occurrences; Arabic characters appear visually reversed."
        )
        return "POOR", reasons

    if total_arabic < 20 and total_chars > 100:
        reasons.append(
            "Native text exists but almost no standard Arabic Unicode characters were detected."
        )
        return "POOR", reasons

    if native_ratio >= 0.8:
        reasons.append(
            f"{len(text_pages)}/{total} probed pages have a clean native Unicode text layer."
        )
        return "GOOD_TEXT_LAYER", reasons

    reasons.append(
        f"Mixed PDF: {len(text_pages)}/{total} pages have native text, {scanned_count}/{total} pages appear scanned."
    )
    return "NEEDS_OCR", reasons


def pick_sample_snippet(pages: list[PageMetrics], max_chars: int = 500) -> tuple[int | None, str]:
    """Return (page_num, snippet) from the richest text page (preferring PyMuPDF, then OCR)."""
    candidates = sorted(
        pages,
        key=lambda p: max(p.pymupdf_non_ws, p.pdfplumber_non_ws, p.ocr_non_ws),
        reverse=True,
    )
    for page in candidates:
        text = page.pymupdf_text.strip() or page.pdfplumber_text.strip() or page.ocr_text.strip()
        if text:
            lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
            joined = "\n".join(lines)
            if len(joined) > max_chars:
                joined = joined[:max_chars].rstrip() + "..."
            return page.page_num, joined
    return None, ""


def assess_rtl_and_order(pages: list[PageMetrics]) -> list[str]:
    notes: list[str] = []
    total_std = sum(p.arabic_chars for p in pages)
    total_pres = sum(p.presentation_forms for p in pages)
    total_garbage = sum(p.garbage_chars for p in pages)
    total_cid = sum(p.cid_tokens for p in pages)
    total_rev_taa = sum(p.reversed_taa_marbuta for p in pages)

    if total_std == 0 and total_pres == 0:
        notes.append(
            "No Arabic Unicode text was extracted from the native layer (expected if scanned)."
        )
        return notes

    notes.append(
        f"Detected {total_std} standard Arabic characters and {total_pres} Arabic Presentation Forms."
    )
    if total_rev_taa > 0:
        notes.append(
            f"Warning: {total_rev_taa} word-initial taa-marbuta ('ة') occurrences found — strong sign that Arabic words are stored in reversed visual order."
        )
    if total_pres > 0:
        notes.append(
            "Warning: Arabic Presentation Forms (FB50-FEFF) were found; inspect the `.txt` files by eye to ensure words are not reversed or disconnected."
        )
    elif total_rev_taa == 0:
        notes.append(
            "Automated check found standard logical Unicode Arabic (no Presentation Forms or reversed taa-marbuta), which usually preserves RTL word order; confirm reading order across columns/headers by eye."
        )
    if total_cid > 0:
        notes.append(
            f"Warning: {total_cid} unresolved `(cid:...)` glyph tokens detected in pdfplumber output."
        )
    if total_garbage > 0:
        notes.append(
            f"Warning: {total_garbage} replacement/Private-Use characters (`U+FFFD`/PUA) detected, indicating missing ToUnicode font mappings on some glyphs."
        )
    return notes


def assess_digits_formulas_tables(pages: list[PageMetrics]) -> list[str]:
    ascii_d = sum(p.ascii_digits for p in pages)
    arabic_d = sum(p.arabic_digits for p in pages)
    formulas = sum(p.formula_hits for p in pages)
    tables = sum(p.pdfplumber_tables for p in pages)

    return [
        f"Digits detected: {ascii_d} Western (`0-9`), {arabic_d} Arabic-Indic/Eastern (`٠-٩`).",
        f"Formula/operator/chemical-token matches: {formulas} (verify subscripts, superscripts, and fractions in the `.txt` outputs by eye).",
        f"Tables detected by pdfplumber across probed pages: {tables}.",
    ]


def build_report_markdown(summary: ProbeSummary) -> str:
    total = len(summary.pages)
    with_text = sum(1 for p in summary.pages if not p.scanned)
    without_text = total - with_text
    avg_fitz = statistics.mean(p.pymupdf_chars for p in summary.pages) if total else 0.0
    avg_plumber = statistics.mean(p.pdfplumber_chars for p in summary.pages) if total else 0.0

    sample_page, sample_text = pick_sample_snippet(summary.pages)
    rtl_notes = assess_rtl_and_order(summary.pages)
    dft_notes = assess_digits_formulas_tables(summary.pages)

    lines: list[str] = [
        f"# PDF Probe Report — `{summary.pdf_path.name}`",
        "",
        f"- **Generated (UTC):** {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')}",
        f"- **PDF path:** `{summary.pdf_path}`",
        f"- **Total PDF pages:** {summary.total_pdf_pages}",
        f"- **Probed pages ({total}):** {', '.join(str(p) for p in summary.probed_pages)}",
        f"- **Scanned threshold:** `< {summary.min_chars_threshold}` non-whitespace characters",
        f"- **Verdict:** **`{summary.verdict}`**",
        "",
        "## Verdict Rationale",
        "",
    ]
    for reason in summary.verdict_reasons:
        lines.append(f"- {reason}")

    lines.extend(
        [
            "",
            "## Summary Statistics",
            "",
            f"- **Pages with native text layer:** {with_text}/{total}",
            f"- **Pages flagged as scanned:** {without_text}/{total}",
            f"- **Average characters/page (PyMuPDF):** {avg_fitz:.1f}",
            f"- **Average characters/page (pdfplumber):** {avg_plumber:.1f}",
        ]
    )

    if summary.ocr_requested:
        lines.append(
            f"- **OCR (`--ocr`, lang=`ara`):** {'Ran on scanned pages' if summary.ocr_ran else 'Skipped'} — {summary.ocr_note}"
        )

    lines.extend(["", "## Per-Page Breakdown", ""])
    lines.append(
        "| Page | PyMuPDF chars (non-ws) | pdfplumber chars (non-ws) | Tables | Scanned? | OCR chars |"
    )
    lines.append("|---:|---:|---:|---:|:---:|---:|")
    for p in summary.pages:
        ocr_col = str(p.ocr_chars) if p.ocr_chars > 0 else "-"
        lines.append(
            f"| {p.page_num} | {p.pymupdf_chars} ({p.pymupdf_non_ws}) | "
            f"{p.pdfplumber_chars} ({p.pdfplumber_non_ws}) | {p.pdfplumber_tables} | "
            f"{'Yes' if p.scanned else 'No'} | {ocr_col} |"
        )

    lines.extend(["", "## Reading Order & RTL Assessment", ""])
    for note in rtl_notes:
        lines.append(f"- {note}")

    lines.extend(["", "## Digits, Formulas & Tables", ""])
    for note in dft_notes:
        lines.append(f"- {note}")

    lines.extend(["", "## Arabic Text Sample (inspect by eye)", ""])
    if sample_text and sample_page is not None:
        lines.append(f"Sample from **page {sample_page}**:")
        lines.append("")
        lines.append("```text")
        lines.append(sample_text)
        lines.append("```")
    else:
        lines.append("_No extractable text sample available (try running with `--ocr` if scanned)._")

    lines.extend(
        [
            "",
            "## Output Artifacts",
            "",
            "- `pymupdf/page_XXX.txt` — raw PyMuPDF text per probed page",
            "- `pdfplumber/page_XXX.txt` — raw pdfplumber text per probed page",
        ]
    )
    if summary.ocr_ran:
        lines.append("- `ocr/page_XXX.txt` — Tesseract Arabic OCR text for scanned pages")

    return "\n".join(lines) + "\n"


def probe_pdf(
    pdf_path: Path,
    page_spec: str,
    out_dir: Path,
    min_chars: int = 40,
    run_ocr: bool = False,
    ocr_dpi: int = 250,
) -> ProbeSummary:
    try:
        import pymupdf
    except ImportError:
        try:
            import fitz as pymupdf
        except ImportError as exc:
            raise RuntimeError(
                "PyMuPDF is required. Install dependencies with: pip install -r ingestion/requirements.txt"
            ) from exc

    try:
        import pdfplumber
    except ImportError as exc:
        raise RuntimeError(
            "pdfplumber is required. Install dependencies with: pip install -r ingestion/requirements.txt"
        ) from exc

    if not pdf_path.is_file():
        raise FileNotFoundError(f"PDF file not found: {pdf_path}")

    ocr_available = False
    ocr_note = ""
    if run_ocr:
        ocr_available, ocr_note = check_tesseract_arabic()
        if not ocr_available:
            print_tesseract_install_guidance(ocr_note)

    pymupdf_dir = out_dir / "pymupdf"
    pdfplumber_dir = out_dir / "pdfplumber"
    ocr_dir = out_dir / "ocr"
    pymupdf_dir.mkdir(parents=True, exist_ok=True)
    pdfplumber_dir.mkdir(parents=True, exist_ok=True)

    summary_pages: list[PageMetrics] = []
    ocr_ran_any = False

    with pymupdf.open(pdf_path) as fitz_doc, pdfplumber.open(pdf_path) as plumber_doc:
        total_pages = len(fitz_doc)
        probed_pages = parse_page_range(page_spec, total_pages)

        for page_num in probed_pages:
            idx = page_num - 1
            fitz_page = fitz_doc[idx]
            plumber_page = plumber_doc.pages[idx]

            fitz_text = fitz_page.get_text("text") or ""
            plumber_text = plumber_page.extract_text() or ""

            try:
                tables_found = len(plumber_page.find_tables())
            except Exception:
                tables_found = 0

            fitz_non_ws = non_ws_len(fitz_text)
            plumber_non_ws = non_ws_len(plumber_text)
            best_non_ws = max(fitz_non_ws, plumber_non_ws)
            is_scanned = best_non_ws < min_chars

            combined_sample = fitz_text if fitz_non_ws >= plumber_non_ws else plumber_text
            # Prefer PyMuPDF for quality metrics if pdfplumber emitted unresolved (cid:...) tokens
            if "(cid:" in combined_sample and fitz_non_ws > 0:
                combined_sample = fitz_text
            q = analyze_text_quality(combined_sample)

            # Save per-page raw text files
            (pymupdf_dir / f"page_{page_num:03d}.txt").write_text(
                fitz_text, encoding="utf-8"
            )
            (pdfplumber_dir / f"page_{page_num:03d}.txt").write_text(
                plumber_text, encoding="utf-8"
            )

            ocr_text = ""
            ocr_chars = 0
            ocr_non_ws_count = 0
            if run_ocr and is_scanned and ocr_available:
                import pytesseract
                from PIL import Image

                ocr_dir.mkdir(parents=True, exist_ok=True)
                pix = fitz_page.get_pixmap(dpi=ocr_dpi)
                img = Image.open(io.BytesIO(pix.tobytes("png")))
                ocr_text = pytesseract.image_to_string(img, lang="ara") or ""
                ocr_chars = len(ocr_text)
                ocr_non_ws_count = non_ws_len(ocr_text)
                (ocr_dir / f"page_{page_num:03d}.txt").write_text(
                    ocr_text, encoding="utf-8"
                )
                ocr_ran_any = True

            summary_pages.append(
                PageMetrics(
                    page_num=page_num,
                    pymupdf_text=fitz_text,
                    pdfplumber_text=plumber_text,
                    pymupdf_chars=len(fitz_text),
                    pymupdf_non_ws=fitz_non_ws,
                    pdfplumber_chars=len(plumber_text),
                    pdfplumber_non_ws=plumber_non_ws,
                    scanned=is_scanned,
                    pdfplumber_tables=tables_found,
                    arabic_chars=q["arabic_chars"],
                    presentation_forms=q["presentation_forms"],
                    garbage_chars=q["garbage_chars"],
                    cid_tokens=q["cid_tokens"],
                    reversed_taa_marbuta=q["reversed_taa_marbuta"],
                    ascii_digits=q["ascii_digits"],
                    arabic_digits=q["arabic_digits"],
                    formula_hits=q["formula_hits"],
                    ocr_text=ocr_text,
                    ocr_chars=ocr_chars,
                    ocr_non_ws=ocr_non_ws_count,
                )
            )

    verdict, verdict_reasons = evaluate_verdict(summary_pages)
    summary = ProbeSummary(
        pdf_path=pdf_path,
        total_pdf_pages=total_pages,
        probed_pages=probed_pages,
        min_chars_threshold=min_chars,
        pages=summary_pages,
        verdict=verdict,
        verdict_reasons=verdict_reasons,
        ocr_requested=run_ocr,
        ocr_ran=ocr_ran_any,
        ocr_note=ocr_note if not ocr_ran_any and run_ocr else (
            "Completed on scanned pages." if ocr_ran_any else "No scanned pages required OCR."
        ),
    )

    report_path = out_dir / "probe_report.md"
    report_path.write_text(build_report_markdown(summary), encoding="utf-8")
    return summary


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Murshid Phase 0 PDF feasibility probe (PyMuPDF + pdfplumber + optional Arabic OCR)."
    )
    parser.add_argument("pdf", type=Path, help="Path to the input PDF file.")
    parser.add_argument(
        "--pages",
        default="1-10",
        help="1-based page range to inspect, e.g. '1-10' or '1-5,12,20-22' (default: 1-10).",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=None,
        help="Output directory for extracted .txt files and probe_report.md (default: ./probe_out/<pdf_stem>).",
    )
    parser.add_argument(
        "--min-chars",
        type=int,
        default=40,
        help="Minimum non-whitespace chars per page to count as having a native text layer (default: 40).",
    )
    parser.add_argument(
        "--ocr",
        action="store_true",
        help="Run Tesseract OCR (lang='ara') on pages flagged as scanned.",
    )
    parser.add_argument(
        "--ocr-dpi",
        type=int,
        default=250,
        help="DPI used when rendering scanned pages for OCR (default: 250).",
    )
    return parser


def main(argv: Iterable[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)

    out_dir: Path = args.out or (Path("probe_out") / args.pdf.stem)

    try:
        summary = probe_pdf(
            pdf_path=args.pdf,
            page_spec=args.pages,
            out_dir=out_dir,
            min_chars=args.min_chars,
            run_ocr=args.ocr,
            ocr_dpi=args.ocr_dpi,
        )
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    with_text = sum(1 for p in summary.pages if not p.scanned)
    total = len(summary.pages)
    print(f"PDF: {summary.pdf_path.name} ({summary.total_pdf_pages} total pages)")
    print(f"Probed: {total} pages | Native text layer: {with_text}/{total} | Scanned: {total - with_text}/{total}")
    print(f"Report: {out_dir / 'probe_report.md'}")
    print(f"VERDICT: {summary.verdict}")
    for reason in summary.verdict_reasons:
        print(f"  - {reason}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
