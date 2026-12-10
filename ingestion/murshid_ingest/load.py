"""Versioned Supabase loader for books and chunks."""

from __future__ import annotations

import json
from pathlib import Path

from .books import BookSpec
from .chunk import load_chunks
from .config import get_supabase_settings
from .embed import embeddings_output_dir


# Must match the `kind` check constraint on `chunks` in supabase/migrations/0001_schema.sql.
DB_CHUNK_KINDS = frozenset({"text", "definition", "worked_example", "exercise"})


def _load_embeddings_map(book: BookSpec) -> tuple[str, int, dict[str, list[float]]]:
    emb_path = embeddings_output_dir(book) / "embeddings.json"
    if not emb_path.is_file():
        raise FileNotFoundError(
            f"No embeddings found at {emb_path}. Run `embed` before `load`."
        )
    payload = json.loads(emb_path.read_text(encoding="utf-8"))
    model = str(payload["embed_model"])
    dim = int(payload["embed_dim"])
    # Keyed by content hash, not chunk_index: re-chunking shifts indices, and a stale
    # embeddings.json must never attach a vector to the wrong text.
    mapping = {str(rec["content_hash"]): rec["embedding"] for rec in payload.get("records", [])}
    return model, dim, mapping


def load_book_to_supabase(
    book: BookSpec,
    dry_run: bool = False,
    batch_size: int = 100,
) -> dict:
    """Insert a new inactive book version + chunks, validate counts, then activate."""
    _, all_chunks = load_chunks(book)
    chunks = [c for c in all_chunks if c.retrievable]
    bad_kinds = sorted({c.kind for c in chunks} - DB_CHUNK_KINDS)
    if bad_kinds:
        raise RuntimeError(
            f"Retrievable chunks have kinds not allowed by the database schema: {bad_kinds}."
        )

    if dry_run:
        print(
            f"[load --dry-run] Would load {len(chunks)} retrievable chunks "
            f"(of {len(all_chunks)}) for "
            f"subject='{book.subject_id}', title='{book.title}', drive_id='{book.drive_id}'. "
            "No writes performed to Supabase."
        )
        return {
            "dry_run": True,
            "chunk_count": len(chunks),
            "written": 0,
        }

    embed_model, embed_dim, emb_map = _load_embeddings_map(book)
    missing = [c.chunk_index for c in chunks if c.content_hash not in emb_map]
    if missing:
        raise RuntimeError(
            f"{len(missing)} chunks have no matching embedding (e.g. chunk_index {missing[:5]}). "
            "Re-run `embed` after `chunk`."
        )

    settings = get_supabase_settings()
    try:
        from supabase import create_client
    except ImportError as exc:
        raise RuntimeError(
            "supabase client is required. Run: pip install -r ingestion/requirements.txt"
        ) from exc

    client = create_client(settings.url, settings.service_role_key)

    existing_resp = (
        client.table("books")
        .select("id, version, is_active")
        .eq("subject_id", book.subject_id)
        .eq("title", book.title)
        .execute()
    )
    existing_rows = existing_resp.data or []
    next_version = max((int(r["version"]) for r in existing_rows), default=0) + 1
    previous_active_ids = [r["id"] for r in existing_rows if r.get("is_active")]

    book_insert = (
        client.table("books")
        .insert(
            {
                "subject_id": book.subject_id,
                "title": book.title,
                "drive_id": book.drive_id or None,
                "version": next_version,
                "is_active": False,
            }
        )
        .execute()
    )
    if not book_insert.data:
        raise RuntimeError("Failed to insert new books row into Supabase.")
    new_book_id = book_insert.data[0]["id"]

    rows = []
    for chunk in chunks:
        vec = emb_map[chunk.content_hash]
        if len(vec) != embed_dim:
            raise RuntimeError(
                f"Chunk {chunk.chunk_index} embedding dim {len(vec)} != {embed_dim}"
            )
        rows.append(
            {
                "book_id": new_book_id,
                "unit": chunk.unit,
                "lesson": chunk.lesson,
                "heading_path": chunk.heading_path,
                "pdf_page_start": chunk.pdf_page_start,
                "pdf_page_end": chunk.pdf_page_end,
                "printed_page": chunk.printed_page,
                "kind": chunk.kind,
                "content": chunk.content,
                "content_norm": chunk.content_norm,
                "embedding": vec,
                "embedding_model": embed_model,
            }
        )

    for start in range(0, len(rows), batch_size):
        batch = rows[start : start + batch_size]
        client.table("chunks").insert(batch).execute()

    count_resp = (
        client.table("chunks")
        .select("id", count="exact")
        .eq("book_id", new_book_id)
        .execute()
    )
    inserted_count = count_resp.count or 0
    if inserted_count != len(chunks):
        raise RuntimeError(
            f"Validation failed for book_id={new_book_id}: "
            f"inserted {inserted_count} chunks, expected {len(chunks)}. "
            "New version remains inactive; previous version untouched."
        )

    # Activate the new version and deactivate older ones in a single transaction
    # (see activate_book_version in 0004_activate_book_version.sql). Old versions are kept.
    client.rpc("activate_book_version", {"p_book_id": new_book_id}).execute()
    if previous_active_ids:
        print(f"[load] Deactivated previous version(s): {', '.join(map(str, previous_active_ids))}")

    print(
        f"[load] Activated book '{book.title}' v{next_version} "
        f"(id={new_book_id}, chunks={inserted_count})."
    )
    return {
        "dry_run": False,
        "book_id": new_book_id,
        "version": next_version,
        "chunk_count": inserted_count,
    }
