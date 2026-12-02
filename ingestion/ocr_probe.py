#!/usr/bin/env python3
"""Standalone Gemini Vision OCR feasibility probe for Murshid (Phase 0).

Renders specified PDF pages to PNG (~200 DPI) using PyMuPDF, transcribes each
page with Gemini Vision (temperature=0), optionally runs Tesseract (`ara`) for
comparison, supports resuming already-transcribed pages, handles HTTP 429 with
exponential backoff, and writes `/tmp/ocr_probe/<model>/ocr_report.md`.

No dependency on the Next.js app. Never prints GEMINI_API_KEY or hard-codes
model names.
"""

from __future__ import annotations

import argparse
import os
import random
import re
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

OCR_PROMPT = """انسخ كل النص المطبوع في هذه الصفحة حرفياً كما هو بالضبط.

التعليمات الصارمة:
1. لا تلخّص، لا تصحّح الأخطاء الإملائية أو النحوية، ولا تُكمل أي جملة ناقصة.
2. حافظ على التواريخ والأرقام (العربية أو الهندية كما وردت) والأسماء والمصطلحات كما هي بالضبط.
3. إذا كانت هناك كلمة أو عبارة غير واضحة أو مطموسة، اكتب مكانها [غير واضح] ولا تخمّن.
4. حافظ على رقم الصفحة المطبوع إن وُجد في الصفحة.
5. تجاهل الصور والرسومات والخرائط، واكتب مكانها [صورة] أو [خريطة] فقط.
6. حافظ على العناوين وترتيب الفقرات كما تظهر في الصفحة.
7. أخرج النص المنسوخ فقط بدون أي مقدمات أو تعليقات أو علامات تنسيق برمجية."""

UNCLEAR_MARKER = "[غير واضح]"
IMAGE_MARKER = "[صورة]"
MAP_MARKER = "[خريطة]"


@dataclass
class OcrPageResult:
    page_num: int
    png_path: Path
    gemini_txt_path: Path
    gemini_status: str  # "ok" | "resumed" | "error"
    gemini_chars: int = 0
    unclear_count: int = 0
    image_count: int = 0
    map_count: int = 0
    tesseract_chars: int | None = None
    error: str | None = None


@dataclass
class OcrRunReport:
    pdf_path: Path
    model: str
    model_slug: str
    out_dir: Path
    dpi: int
    probed_pages: list[int]
    tesseract_enabled: bool
    tesseract_available: bool
    tesseract_note: str = ""
    results: list[OcrPageResult] = field(default_factory=list)


def sanitize_model_name(model: str) -> str:
    cleaned = model.strip().removeprefix("models/")
    slug = re.sub(r"[^A-Za-z0-9._-]+", "_", cleaned).strip("._-")
    return slug or "unknown-model"


def parse_page_range(spec: str, total_pages: int) -> list[int]:
    """Parse a 1-based page range like '30-34' or '1-3,10'."""
    if total_pages <= 0:
        return []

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
        raise ValueError(
            f"No valid pages in '{spec}' for PDF with {total_pages} pages."
        )
    return result


def load_env_local() -> None:
    """Load .env.local without overriding variables already set in the shell."""
    try:
        from dotenv import load_dotenv
    except ImportError as exc:
        raise RuntimeError(
            "python-dotenv is required. Run: pip install -r ingestion/requirements.txt"
        ) from exc

    candidates = [
        Path.cwd() / ".env.local",
        Path(__file__).resolve().parent.parent / ".env.local",
    ]
    seen: set[Path] = set()
    for candidate in candidates:
        resolved = candidate.resolve()
        if resolved in seen:
            continue
        seen.add(resolved)
        if resolved.is_file():
            load_dotenv(resolved, override=False)


def check_tesseract_ara() -> tuple[bool, str]:
    try:
        import pytesseract  # noqa: F401
        from PIL import Image  # noqa: F401
    except ImportError:
        return (
            False,
            "Tesseract skipped: install pytesseract & Pillow (pip install -r ingestion/requirements.txt).",
        )

    tesseract_bin = shutil.which("tesseract")
    if not tesseract_bin:
        return (
            False,
            "Tesseract skipped: install 'tesseract-ocr' and Arabic data 'tesseract-ocr-ara' (e.g. sudo apt install tesseract-ocr tesseract-ocr-ara).",
        )

    try:
        proc = subprocess.run(
            [tesseract_bin, "--list-langs"],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        langs = {
            ln.strip()
            for ln in f"{proc.stdout}\n{proc.stderr}".splitlines()
            if ln.strip()
        }
        if "ara" not in langs:
            return (
                False,
                "Tesseract skipped: install the Arabic language pack 'ara' (e.g. sudo apt install tesseract-ocr-ara).",
            )
    except Exception as exc:
        return False, f"Tesseract skipped: could not inspect languages ({exc})."

    return True, "Tesseract (ara) available."


def extract_retry_after_seconds(exc: Exception) -> float | None:
    resp = getattr(exc, "response", None)
    headers = getattr(resp, "headers", None)
    if headers and hasattr(headers, "get"):
        val = headers.get("retry-after") or headers.get("Retry-After")
        if val:
            try:
                return max(0.0, float(val))
            except ValueError:
                return None
    return None


def is_retryable_rate_or_transient_error(exc: Exception) -> bool:
    code = getattr(exc, "code", None)
    status = str(getattr(exc, "status", "") or "").upper()
    msg = str(exc).lower()
    if code in (429, 500, 502, 503, 504):
        return True
    if "resource_exhausted" in status or "unavailable" in status:
        return True
    if "429" in msg or "rate limit" in msg or "resource exhausted" in msg:
        return True
    return False


def transcribe_page_with_gemini(
    client: object,
    model: str,
    png_bytes: bytes,
    max_retries: int = 5,
    base_delay: float = 2.0,
) -> str:
    from google.genai import types

    config = types.GenerateContentConfig(temperature=0.0)
    image_part = types.Part.from_bytes(data=png_bytes, mime_type="image/png")

    last_exc: Exception | None = None
    for attempt in range(max_retries + 1):
        try:
            response = client.models.generate_content(  # type: ignore[attr-defined]
                model=model,
                contents=[image_part, OCR_PROMPT],
                config=config,
            )
            text = (getattr(response, "text", None) or "").strip()
            if not text:
                raise RuntimeError("Gemini returned an empty transcription.")
            return text
        except Exception as exc:
            last_exc = exc
            if attempt >= max_retries or not is_retryable_rate_or_transient_error(exc):
                raise
            retry_after = extract_retry_after_seconds(exc)
            exp_delay = base_delay * (2**attempt) + random.uniform(0.0, 1.0)
            wait_s = max(exp_delay, retry_after or 0.0)
            print(
                f"  [backoff] Rate-limited/transient error (attempt {attempt + 1}/{max_retries}); waiting {wait_s:.1f}s...",
                file=sys.stderr,
            )
            time.sleep(wait_s)

    assert last_exc is not None
    raise last_exc


def build_report_markdown(report: OcrRunReport) -> str:
    total_pages = len(report.results)
    ok_pages = sum(1 for r in report.results if r.gemini_status in ("ok", "resumed"))
    resumed_pages = sum(1 for r in report.results if r.gemini_status == "resumed")
    err_pages = [r for r in report.results if r.gemini_status == "error"]
    total_chars = sum(r.gemini_chars for r in report.results)
    total_unclear = sum(r.unclear_count for r in report.results)

    lines: list[str] = [
        f"# OCR Probe Report — `{report.pdf_path.name}` (`{report.model}`)",
        "",
        f"- **Generated (UTC):** {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')}",
        f"- **PDF path:** `{report.pdf_path}`",
        f"- **Model (`GEMINI_VISION_MODEL`):** `{report.model}`",
        f"- **Output dir:** `{report.out_dir}`",
        f"- **Render DPI:** {report.dpi}",
        f"- **Pages requested ({total_pages}):** {', '.join(str(p) for p in report.probed_pages)}",
        f"- **Pages succeeded:** {ok_pages}/{total_pages} (resumed from cache: {resumed_pages})",
        f"- **Total Gemini characters:** {total_chars}",
        f"- **Total `{UNCLEAR_MARKER}` markers:** {total_unclear}",
    ]

    if report.tesseract_enabled:
        lines.append(
            f"- **Tesseract (`--tesseract`):** {'Enabled' if report.tesseract_available else 'Unavailable'} — {report.tesseract_note}"
        )

    lines.extend(["", "## Per-Page Metrics", ""])
    if report.tesseract_enabled and report.tesseract_available:
        lines.append(
            "| Page | Status | Gemini chars | `[غير واضح]` | `[صورة]` | `[خريطة]` | Tesseract chars | Error |"
        )
        lines.append("|---:|:---|---:|---:|---:|---:|---:|:---|")
        for r in report.results:
            tess_col = str(r.tesseract_chars) if r.tesseract_chars is not None else "-"
            err_col = (r.error or "-").replace("|", "\\|").replace("\n", " ")
            lines.append(
                f"| {r.page_num} | {r.gemini_status} | {r.gemini_chars} | "
                f"{r.unclear_count} | {r.image_count} | {r.map_count} | {tess_col} | {err_col} |"
            )
    else:
        lines.append(
            "| Page | Status | Gemini chars | `[غير واضح]` | `[صورة]` | `[خريطة]` | Error |"
        )
        lines.append("|---:|:---|---:|---:|---:|---:|:---|")
        for r in report.results:
            err_col = (r.error or "-").replace("|", "\\|").replace("\n", " ")
            lines.append(
                f"| {r.page_num} | {r.gemini_status} | {r.gemini_chars} | "
                f"{r.unclear_count} | {r.image_count} | {r.map_count} | {err_col} |"
            )

    lines.extend(["", "## Errors", ""])
    if err_pages:
        for r in err_pages:
            lines.append(f"- **Page {r.page_num}:** {r.error}")
    else:
        lines.append("- None.")

    lines.extend(["", "## Saved Artifacts", ""])
    lines.append("- `page_NNN.png` — rendered PDF page images")
    lines.append("- `gemini_page_NNN.txt` — Gemini Vision transcription per page")
    if report.tesseract_enabled and report.tesseract_available:
        lines.append("- `tesseract_page_NNN.txt` — Tesseract Arabic transcription per page")

    return "\n".join(lines) + "\n"


def run_ocr_probe(
    pdf_path: Path,
    page_spec: str,
    dpi: int = 200,
    out_dir_override: Path | None = None,
    use_tesseract: bool = False,
) -> OcrRunReport:
    load_env_local()

    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    model = (os.environ.get("GEMINI_VISION_MODEL") or "").strip()
    if not api_key:
        raise RuntimeError(
            "GEMINI_API_KEY is missing. Set it in .env.local or the environment."
        )
    if not model:
        raise RuntimeError(
            "GEMINI_VISION_MODEL is missing. Set it in .env.local or the environment."
        )

    if not pdf_path.is_file():
        raise FileNotFoundError(f"PDF file not found: {pdf_path}")

    try:
        import pymupdf
    except ImportError as exc:
        raise RuntimeError(
            "PyMuPDF is required. Run: pip install -r ingestion/requirements.txt"
        ) from exc

    try:
        from google import genai
    except ImportError as exc:
        raise RuntimeError(
            "google-genai is required. Run: pip install -r ingestion/requirements.txt"
        ) from exc

    model_slug = sanitize_model_name(model)
    out_dir = out_dir_override or (Path("/tmp/ocr_probe") / model_slug)
    out_dir.mkdir(parents=True, exist_ok=True)

    tess_ok = False
    tess_note = ""
    if use_tesseract:
        tess_ok, tess_note = check_tesseract_ara()
        if not tess_ok:
            print(tess_note)

    client = genai.Client(api_key=api_key)

    with pymupdf.open(pdf_path) as doc:
        probed_pages = parse_page_range(page_spec, len(doc))
        report = OcrRunReport(
            pdf_path=pdf_path,
            model=model,
            model_slug=model_slug,
            out_dir=out_dir,
            dpi=dpi,
            probed_pages=probed_pages,
            tesseract_enabled=use_tesseract,
            tesseract_available=tess_ok,
            tesseract_note=tess_note,
        )

        for page_num in probed_pages:
            png_path = out_dir / f"page_{page_num:03d}.png"
            gemini_txt_path = out_dir / f"gemini_page_{page_num:03d}.txt"

            if png_path.is_file() and png_path.stat().st_size > 0:
                png_bytes = png_path.read_bytes()
            else:
                pix = doc[page_num - 1].get_pixmap(dpi=dpi)
                png_bytes = pix.tobytes("png")
                png_path.write_bytes(png_bytes)

            result = OcrPageResult(
                page_num=page_num,
                png_path=png_path,
                gemini_txt_path=gemini_txt_path,
                gemini_status="error",
            )

            if gemini_txt_path.is_file() and gemini_txt_path.stat().st_size > 0:
                text = gemini_txt_path.read_text(encoding="utf-8")
                result.gemini_status = "resumed"
                result.gemini_chars = len(text)
                result.unclear_count = text.count(UNCLEAR_MARKER)
                result.image_count = text.count(IMAGE_MARKER)
                result.map_count = text.count(MAP_MARKER)
                print(f"[page {page_num}] Resumed existing {gemini_txt_path.name}")
            else:
                print(f"[page {page_num}] Sending to Gemini ({model})...")
                try:
                    text = transcribe_page_with_gemini(client, model, png_bytes)
                    gemini_txt_path.write_text(text + "\n", encoding="utf-8")
                    result.gemini_status = "ok"
                    result.gemini_chars = len(text)
                    result.unclear_count = text.count(UNCLEAR_MARKER)
                    result.image_count = text.count(IMAGE_MARKER)
                    result.map_count = text.count(MAP_MARKER)
                except Exception as exc:
                    err_text = str(exc).replace(api_key, "[REDACTED]")
                    result.gemini_status = "error"
                    result.error = err_text
                    print(f"[page {page_num}] Error: {err_text}", file=sys.stderr)

            if use_tesseract and tess_ok:
                import pytesseract
                from PIL import Image

                tess_txt_path = out_dir / f"tesseract_page_{page_num:03d}.txt"
                if tess_txt_path.is_file() and tess_txt_path.stat().st_size > 0:
                    tess_text = tess_txt_path.read_text(encoding="utf-8")
                else:
                    with Image.open(png_path) as img:
                        tess_text = pytesseract.image_to_string(img, lang="ara") or ""
                    tess_txt_path.write_text(tess_text, encoding="utf-8")
                result.tesseract_chars = len(tess_text)

            report.results.append(result)

    report_path = out_dir / "ocr_report.md"
    report_path.write_text(build_report_markdown(report), encoding="utf-8")
    return report


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Murshid Phase 0 Gemini Vision OCR feasibility probe."
    )
    parser.add_argument("pdf", type=Path, help="Path to the input PDF file.")
    parser.add_argument(
        "--pages",
        default="30-34",
        help="1-based page range to transcribe, e.g. '30-34' (default: 30-34).",
    )
    parser.add_argument(
        "--dpi",
        type=int,
        default=200,
        help="PNG render resolution in DPI (default: 200).",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=None,
        help="Optional output directory override (default: /tmp/ocr_probe/<model>).",
    )
    parser.add_argument(
        "--tesseract",
        action="store_true",
        help="Also run Tesseract (lang='ara') for side-by-side comparison if installed.",
    )
    return parser


def main(argv: Iterable[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)

    try:
        report = run_ocr_probe(
            pdf_path=args.pdf,
            page_spec=args.pages,
            dpi=args.dpi,
            out_dir_override=args.out,
            use_tesseract=args.tesseract,
        )
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    ok_count = sum(1 for r in report.results if r.gemini_status in ("ok", "resumed"))
    print(
        f"Model: {report.model} | Pages OK: {ok_count}/{len(report.results)} | Report: {report.out_dir / 'ocr_report.md'}"
    )
    return 0 if ok_count == len(report.results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
