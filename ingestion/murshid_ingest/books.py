"""Book registry reader and local PDF resolver based on lib/data.json."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

from .config import DATA_JSON_PATH, RAW_DIR


@dataclass(frozen=True)
class BookSpec:
    subject_id: str
    subject_title: str
    book_id: str
    title: str
    drive_id: str
    slug: str

    @property
    def raw_dir(self) -> Path:
        return RAW_DIR / self.subject_id

    @property
    def preferred_pdf_path(self) -> Path:
        return self.raw_dir / f"{self.slug}.pdf"


def _make_slug(subject_id: str, book_id: str) -> str:
    raw = f"{subject_id}-{book_id}".lower()
    return re.sub(r"[^a-z0-9_-]+", "-", raw).strip("-")


def load_books(
    subject_id: str | None = None,
    data_json_path: Path = DATA_JSON_PATH,
) -> list[BookSpec]:
    """Read book entries from lib/data.json, optionally filtered by subject_id."""
    if not data_json_path.is_file():
        raise FileNotFoundError(f"lib/data.json not found at {data_json_path}")

    payload = json.loads(data_json_path.read_text(encoding="utf-8"))
    subjects = payload.get("subjects")
    if not isinstance(subjects, dict):
        raise ValueError("Invalid lib/data.json format: expected 'subjects' object.")

    if subject_id is not None and subject_id not in subjects:
        available = ", ".join(sorted(subjects.keys()))
        raise ValueError(
            f"Unknown subject '{subject_id}'. Available subjects: {available}"
        )

    items = (
        [(subject_id, subjects[subject_id])]
        if subject_id is not None
        else list(subjects.items())
    )

    books: list[BookSpec] = []
    for subj_key, subj_data in items:
        subj_title = str(subj_data.get("title") or subj_key).strip()
        resources = subj_data.get("resources") or {}
        raw_books = resources.get("books") or []
        for idx, entry in enumerate(raw_books, start=1):
            if entry.get("type", "pdf") != "pdf":
                continue
            book_id = str(entry.get("id") or f"b{idx}").strip()
            title = str(entry.get("title") or f"{subj_title} ({book_id})").strip()
            drive_id = str(entry.get("url") or "").strip()
            books.append(
                BookSpec(
                    subject_id=subj_key,
                    subject_title=subj_title,
                    book_id=book_id,
                    title=title,
                    drive_id=drive_id,
                    slug=_make_slug(subj_key, book_id),
                )
            )
    return books


def resolve_local_pdf(book: BookSpec, subject_book_count: int = 1) -> Path | None:
    """Locate a local PDF for `book` under ingestion/data/raw/<subject_id>/."""
    candidates = [
        book.raw_dir / f"{book.slug}.pdf",
        book.raw_dir / f"{book.book_id}.pdf",
    ]
    if subject_book_count == 1:
        candidates.append(book.raw_dir / "book.pdf")

    for path in candidates:
        if path.is_file() and path.stat().st_size > 0:
            return path

    if subject_book_count == 1 and book.raw_dir.is_dir():
        pdfs = sorted(p for p in book.raw_dir.glob("*.pdf") if p.is_file())
        if len(pdfs) == 1:
            return pdfs[0]

    return None


def download_from_drive(book: BookSpec, dest_path: Path | None = None) -> Path:
    """Attempt a single public Drive export download; instruct user if blocked."""
    if not book.drive_id:
        raise RuntimeError(
            f"Book '{book.slug}' ({book.title}) has no Drive ID in lib/data.json. "
            f"Place the PDF manually at: {book.raw_dir / 'book.pdf'}"
        )

    target = dest_path or book.preferred_pdf_path
    target.parent.mkdir(parents=True, exist_ok=True)
    export_url = f"https://drive.google.com/uc?export=download&id={book.drive_id}"

    try:
        import requests
    except ImportError as exc:
        raise RuntimeError(
            "requests is required for Drive download. Place the PDF manually at "
            f"{target} or install requirements."
        ) from exc

    manual_msg = (
        f"Could not download '{book.title}' automatically from Google Drive "
        f"(ID: {book.drive_id}).\n"
        f"Please download it manually in your browser from:\n"
        f"  https://drive.google.com/file/d/{book.drive_id}/view\n"
        f"and save it to:\n"
        f"  {target}\n"
        f"(or {book.raw_dir / 'book.pdf'} if this subject has a single book)."
    )

    try:
        resp = requests.get(export_url, stream=True, timeout=30)
    except Exception as exc:
        raise RuntimeError(f"{manual_msg}\nDetails: {exc}") from exc

    if resp.status_code != 200:
        raise RuntimeError(f"{manual_msg}\nHTTP status: {resp.status_code}")

    content_type = (resp.headers.get("Content-Type") or "").lower()
    iterator = resp.iter_content(chunk_size=65536)
    first_chunk = next(iterator, b"")

    if "text/html" in content_type or not first_chunk.startswith(b"%PDF-"):
        raise RuntimeError(
            f"{manual_msg}\nDrive returned a confirmation/HTML page instead of a PDF."
        )

    tmp_path = target.with_suffix(".pdf.part")
    try:
        with tmp_path.open("wb") as fh:
            fh.write(first_chunk)
            for chunk in iterator:
                if chunk:
                    fh.write(chunk)
        tmp_path.replace(target)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise

    return target


def ensure_book_pdf(
    book: BookSpec,
    subject_book_count: int = 1,
    allow_download: bool = True,
) -> Path:
    """Return local PDF path, attempting public Drive download if missing."""
    existing = resolve_local_pdf(book, subject_book_count=subject_book_count)
    if existing is not None:
        return existing
    if not allow_download:
        raise FileNotFoundError(
            f"PDF not found for '{book.slug}'. Place it at {book.raw_dir / 'book.pdf'}"
        )
    return download_from_drive(book)
