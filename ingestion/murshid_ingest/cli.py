"""CLI entry point for the Murshid ingestion pipeline."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Iterable

from .books import BookSpec, ensure_book_pdf, load_books, resolve_local_pdf
from .chunk import chunk_book
from .clean import clean_book
from .embed import embed_book
from .extract import extract_book
from .load import activate_existing_version, list_book_versions, load_book_to_supabase
from .report import generate_report
from .structure import structure_book
from .structure_toc import run_structure_from_toc


def _select_books(subject: str, book_filter: str | None) -> list[tuple[BookSpec, int]]:
    books = load_books(subject_id=subject)
    total_for_subject = len(books)
    if not books:
        raise RuntimeError(f"No PDF books found for subject '{subject}' in lib/data.json.")
    if book_filter:
        filtered = [
            b for b in books if b.book_id == book_filter or b.slug == book_filter
        ]
        if not filtered:
            available = ", ".join(f"{b.book_id} ({b.slug})" for b in books)
            raise RuntimeError(
                f"Book '{book_filter}' not found for '{subject}'. Available: {available}"
            )
        books = filtered
    return [(b, total_for_subject) for b in books]


def _cmd_probe(args: argparse.Namespace) -> int:
    import subprocess
    from .config import INGESTION_DIR

    pdf_path: Path | None = args.pdf
    if pdf_path is None:
        if not args.subject:
            raise RuntimeError("Provide either --subject or --pdf for `probe`.")
        selected = _select_books(args.subject, args.book)
        book, count = selected[0]
        pdf_path = resolve_local_pdf(book, subject_book_count=count)
        if pdf_path is None:
            pdf_path = ensure_book_pdf(book, subject_book_count=count)

    probe_script = INGESTION_DIR / "probe_pdf.py"
    cmd = [sys.executable, str(probe_script), str(pdf_path)]
    if args.pages:
        cmd.extend(["--pages", args.pages])
    return subprocess.call(cmd)


def _cmd_extract(args: argparse.Namespace) -> int:
    for book, count in _select_books(args.subject, args.book):
        pdf_path = ensure_book_pdf(book, subject_book_count=count, allow_download=not args.no_download)
        summary = extract_book(
            book=book,
            pdf_path=pdf_path,
            page_spec=args.pages,
            dpi=args.dpi,
            delay_seconds=args.delay,
            force=args.force,
        )
        print(
            f"[extract] Done for {book.slug}: {len(summary.pages)}/{len(summary.requested_pages)} pages "
            f"(ocr={summary.ocr_count}, native={summary.native_count}, resumed={summary.resumed_count}, "
            f"model={summary.ocr_model or 'native'})"
        )
        if summary.quota_exhausted:
            print("quota exhausted, resume later")
            return 0
    return 0


def _cmd_clean(args: argparse.Namespace) -> int:
    for book, _ in _select_books(args.subject, args.book):
        pages = clean_book(book, page_spec=args.pages)
        print(f"[clean] Cleaned {len(pages)} pages for {book.slug}.")
    return 0


def _cmd_structure(args: argparse.Namespace) -> int:
    for book, _ in _select_books(args.subject, args.book):
        blocks = structure_book(book, page_spec=args.pages)
        print(f"[structure] Built {len(blocks)} blocks for {book.slug}.")
    return 0


def _cmd_structure_from_toc(args: argparse.Namespace) -> int:
    for book, count in _select_books(args.subject, args.book):
        pdf_path = ensure_book_pdf(book, subject_book_count=count, allow_download=not args.no_download)
        out_path, _, table_str = run_structure_from_toc(
            book=book,
            pdf_path=pdf_path,
            toc_pages_spec=args.toc_pages,
            offset_pages_spec=args.offset_pages,
            window=args.window,
        )
        print(f"[structure-from-toc] Wrote draft: {out_path}\n")
        print(table_str)
    return 0


def _cmd_chunk(args: argparse.Namespace) -> int:
    for book, _ in _select_books(args.subject, args.book):
        chunks = chunk_book(
            book,
            target_min_words=args.min_words,
            target_max_words=args.max_words,
        )
        print(f"[chunk] Created {len(chunks)} chunks for {book.slug}.")
    return 0


def _cmd_embed(args: argparse.Namespace) -> int:
    for book, _ in _select_books(args.subject, args.book):
        res = embed_book(book, batch_size=args.batch_size)
        if res.get("quota_exhausted"):
            print("quota exhausted, resume later")
            return 0
        print(f"[embed] Embedded {res['embedded_count']}/{res['total_chunks']} chunks for {book.slug}.")
    return 0


def _cmd_load(args: argparse.Namespace) -> int:
    for book, _ in _select_books(args.subject, args.book):
        load_book_to_supabase(book, dry_run=args.dry_run)
    return 0


def _cmd_versions(args: argparse.Namespace) -> int:
    for book, _ in _select_books(args.subject, args.book):
        list_book_versions(book)
    return 0


def _cmd_activate(args: argparse.Namespace) -> int:
    for book, _ in _select_books(args.subject, args.book):
        activate_existing_version(book, args.version)
    return 0


def _cmd_report(args: argparse.Namespace) -> int:
    for book, _ in _select_books(args.subject, args.book):
        report_path = generate_report(
            book,
            page_spec=args.pages,
            sample_size=args.sample_size,
            seed=args.seed,
        )
        print(f"[report] Wrote quality report: {report_path}")
    return 0


def _cmd_all(args: argparse.Namespace) -> int:
    for book, count in _select_books(args.subject, args.book):
        pdf_path = ensure_book_pdf(book, subject_book_count=count, allow_download=not args.no_download)
        extract_summary = extract_book(
            book=book,
            pdf_path=pdf_path,
            page_spec=args.pages,
            dpi=args.dpi,
            delay_seconds=args.delay,
            force=args.force,
        )
        if extract_summary.quota_exhausted:
            print(
                f"quota exhausted, resume later — stopping before clean/structure/chunk/report "
                f"for {book.slug}."
            )
            return 0

        cleaned = clean_book(book, page_spec=args.pages)
        print(f"[clean] Cleaned {len(cleaned)} pages for {book.slug}.")

        blocks = structure_book(book, page_spec=args.pages)
        print(f"[structure] Built {len(blocks)} blocks for {book.slug}.")

        chunks = chunk_book(
            book,
            target_min_words=args.min_words,
            target_max_words=args.max_words,
        )
        print(f"[chunk] Created {len(chunks)} chunks for {book.slug}.")

        report_path = generate_report(
            book,
            page_spec=args.pages,
            sample_size=args.sample_size,
            seed=args.seed,
        )
        print(f"[report] Wrote quality report: {report_path}")

        if args.dry_run:
            print("[embed] Skipped in --dry-run unless `embed` is run explicitly.")
        elif args.skip_embed:
            # Loading without fresh embeddings could pair chunks with stale vectors.
            print("[embed] Skipped (--skip-embed); skipping Supabase load too.")
            continue
        else:
            emb_res = embed_book(book, batch_size=args.batch_size)
            if emb_res.get("quota_exhausted"):
                print("quota exhausted, resume later")
                return 0

        load_book_to_supabase(book, dry_run=args.dry_run)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m murshid_ingest.cli",
        description="Murshid textbook ingestion CLI.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    def add_common_flags(p: argparse.ArgumentParser, require_subject: bool = True) -> None:
        p.add_argument("--subject", required=require_subject, help="Subject ID from lib/data.json (e.g. history).")
        p.add_argument("--book", default=None, help="Optional book ID (e.g. b1) or slug.")
        p.add_argument("--pages", default=None, help="Optional 1-based page range, e.g. '30-60' or '1-5,10'.")

    p_probe = sub.add_parser("probe", help="Run Phase 0 PDF probe.")
    add_common_flags(p_probe, require_subject=False)
    p_probe.add_argument("--pdf", type=Path, default=None, help="Direct path to PDF.")

    p_extract = sub.add_parser("extract", help="Extract page text (native or Gemini Vision OCR).")
    add_common_flags(p_extract)
    p_extract.add_argument("--dpi", type=int, default=200)
    p_extract.add_argument("--delay", type=float, default=0.5, help="Delay seconds between OCR calls.")
    p_extract.add_argument("--force", action="store_true", help="Ignore per-page disk cache.")
    p_extract.add_argument("--no-download", action="store_true", help="Do not attempt Drive download if PDF is missing.")

    p_clean = sub.add_parser("clean", help="Clean extracted page text.")
    add_common_flags(p_clean)

    p_structure = sub.add_parser("structure", help="Detect headings and block kinds.")
    add_common_flags(p_structure)

    p_toc = sub.add_parser(
        "structure-from-toc",
        help="OCR TOC pages, verify pdf_offset, and generate draft structure JSON.",
    )
    add_common_flags(p_toc)
    p_toc.add_argument("--toc-pages", default="6-8", help="PDF page range of TOC (default: 6-8).")
    p_toc.add_argument("--offset-pages", default="9-11", help="3 PDF pages to verify printed offset (default: 9-11).")
    p_toc.add_argument("--window", type=int, default=6, help="Verification search window ±pages (default: 6).")
    p_toc.add_argument("--no-download", action="store_true", help="Do not attempt Drive download if PDF is missing.")

    p_chunk = sub.add_parser("chunk", help="Build heading-aware chunks.")
    add_common_flags(p_chunk)
    p_chunk.add_argument("--min-words", type=int, default=300)
    p_chunk.add_argument("--max-words", type=int, default=550)

    p_embed = sub.add_parser("embed", help="Generate document embeddings with disk cache.")
    add_common_flags(p_embed)
    p_embed.add_argument("--batch-size", type=int, default=32)

    p_load = sub.add_parser("load", help="Load chunks into Supabase (versioned).")
    add_common_flags(p_load)
    p_load.add_argument("--dry-run", action="store_true", help="Validate without writing to Supabase.")

    p_versions = sub.add_parser("versions", help="List loaded versions of a book in Supabase.")
    add_common_flags(p_versions)

    p_activate = sub.add_parser(
        "activate", help="Activate an already loaded version (rollback) and clear cached answers."
    )
    add_common_flags(p_activate)
    p_activate.add_argument("--version", type=int, required=True, help="Version number from `versions`.")

    p_report = sub.add_parser("report", help="Generate markdown quality report.")
    add_common_flags(p_report)
    p_report.add_argument("--sample-size", type=int, default=20)
    p_report.add_argument("--seed", type=int, default=42)

    p_all = sub.add_parser("all", help="Run full pipeline (extract -> clean -> structure -> chunk -> report -> [embed -> load]).")
    add_common_flags(p_all)
    p_all.add_argument("--dpi", type=int, default=200)
    p_all.add_argument("--delay", type=float, default=0.5)
    p_all.add_argument("--force", action="store_true")
    p_all.add_argument("--no-download", action="store_true")
    p_all.add_argument("--min-words", type=int, default=300)
    p_all.add_argument("--max-words", type=int, default=550)
    p_all.add_argument("--batch-size", type=int, default=32)
    p_all.add_argument("--sample-size", type=int, default=20)
    p_all.add_argument("--seed", type=int, default=42)
    p_all.add_argument("--skip-embed", action="store_true", help="Skip embedding step.")
    p_all.add_argument("--dry-run", action="store_true", help="Skip Supabase writes (and skip embedding).")

    return parser


def main(argv: Iterable[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)

    handlers = {
        "probe": _cmd_probe,
        "extract": _cmd_extract,
        "clean": _cmd_clean,
        "structure": _cmd_structure,
        "structure-from-toc": _cmd_structure_from_toc,
        "chunk": _cmd_chunk,
        "embed": _cmd_embed,
        "load": _cmd_load,
        "versions": _cmd_versions,
        "activate": _cmd_activate,
        "report": _cmd_report,
        "all": _cmd_all,
    }
    try:
        return handlers[args.command](args)
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
