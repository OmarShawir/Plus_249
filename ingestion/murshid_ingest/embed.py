"""Batch document embeddings with disk cache and backoff (O3: RETRIEVAL_DOCUMENT)."""

from __future__ import annotations

import json
import random
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from .books import BookSpec
from .chunk import TextChunk, load_chunks
from .config import EMBEDDINGS_DIR, get_embed_settings
from .ocr import QuotaExhaustedError, is_quota_or_rate_error, is_transient_error


def embeddings_output_dir(book: BookSpec) -> Path:
    return EMBEDDINGS_DIR / book.subject_id / book.slug


def _cache_path(book: BookSpec) -> Path:
    return embeddings_output_dir(book) / "cache.json"


def _load_embedding_cache(path: Path) -> dict[str, list[float]]:
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data.get("vectors", {}) if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_embedding_cache(
    path: Path,
    embed_model: str,
    embed_dim: int,
    vectors: dict[str, list[float]],
) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(".json.tmp")
    payload = {
        "embed_model": embed_model,
        "embed_dim": embed_dim,
        "count": len(vectors),
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "vectors": vectors,
    }
    tmp_path.write_text(json.dumps(payload), encoding="utf-8")
    tmp_path.replace(path)


def _embed_batch_with_retry(
    client: object,
    model: str,
    dimensions: int,
    texts: list[str],
    api_key_for_redaction: str = "",
    max_retries: int = 5,
    base_delay: float = 2.0,
) -> list[list[float]]:
    from google.genai import types

    config = types.EmbedContentConfig(
        task_type="RETRIEVAL_DOCUMENT",
        output_dimensionality=dimensions,
    )

    last_exc: Exception | None = None
    for attempt in range(max_retries + 1):
        try:
            response = client.models.embed_content(  # type: ignore[attr-defined]
                model=model,
                contents=texts,
                config=config,
            )
            embeddings = getattr(response, "embeddings", None) or []
            if len(embeddings) != len(texts):
                raise RuntimeError(
                    f"Expected {len(texts)} embeddings, received {len(embeddings)}."
                )
            vectors: list[list[float]] = []
            for emb in embeddings:
                values = list(getattr(emb, "values", None) or [])
                if len(values) != dimensions:
                    raise RuntimeError(
                        f"Embedding dimension mismatch: expected {dimensions}, got {len(values)}."
                    )
                vectors.append([float(v) for v in values])
            return vectors
        except Exception as exc:
            last_exc = exc
            quota_err = is_quota_or_rate_error(exc)
            transient_err = is_transient_error(exc)
            if attempt >= max_retries or not (quota_err or transient_err):
                safe_msg = str(exc)
                if api_key_for_redaction:
                    safe_msg = safe_msg.replace(api_key_for_redaction, "[REDACTED]")
                if quota_err:
                    raise QuotaExhaustedError(safe_msg) from exc
                raise RuntimeError(safe_msg) from exc

            wait_s = min(base_delay * (2**attempt) + random.uniform(0.0, 1.0), 120.0)
            print(
                f"  [backoff] Embedding rate-limited/transient error "
                f"(attempt {attempt + 1}/{max_retries + 1}); waiting {wait_s:.1f}s...",
                file=sys.stderr,
            )
            time.sleep(wait_s)

    assert last_exc is not None
    raise QuotaExhaustedError(str(last_exc))


def embed_book(
    book: BookSpec,
    batch_size: int = 32,
    delay_seconds: float = 0.25,
) -> dict:
    """Embed all chunks for `book` with disk caching by (model, dim, content_hash)."""
    settings = get_embed_settings()
    try:
        from google import genai
    except ImportError as exc:
        raise RuntimeError(
            "google-genai is required. Run: pip install -r ingestion/requirements.txt"
        ) from exc

    manifest, all_chunks = load_chunks(book)
    # Only retrievable chunks are embedded and loaded; exercises, front matter and
    # appendices stay in chunks.json for the quality report only.
    chunks = [c for c in all_chunks if c.retrievable]
    cache_file = _cache_path(book)
    cache = _load_embedding_cache(cache_file)

    client = genai.Client(api_key=settings.api_key)
    pending: list[tuple[str, TextChunk]] = []
    for chunk in chunks:
        key = f"{settings.embed_model}:{settings.embed_dim}:{chunk.content_hash}"
        if key not in cache or len(cache[key]) != settings.embed_dim:
            pending.append((key, chunk))

    print(
        f"[embed] {len(chunks)} retrievable chunks (of {len(all_chunks)}) | "
        f"{len(chunks) - len(pending)} cached | {len(pending)} to embed "
        f"(model={settings.embed_model}, dim={settings.embed_dim})"
    )

    for start in range(0, len(pending), batch_size):
        batch = pending[start : start + batch_size]
        texts = [item[1].content for item in batch]
        try:
            vectors = _embed_batch_with_retry(
                client=client,
                model=settings.embed_model,
                dimensions=settings.embed_dim,
                texts=texts,
                api_key_for_redaction=settings.api_key,
            )
        except QuotaExhaustedError as exc:
            _save_embedding_cache(cache_file, settings.embed_model, settings.embed_dim, cache)
            print(
                f"\nquota exhausted, resume later — saved {len(cache)} cached embeddings "
                f"to {cache_file} ({exc})."
            )
            return {
                "completed": False,
                "quota_exhausted": True,
                "embedded_count": len(cache),
                "total_chunks": len(chunks),
            }

        for (key, _), vec in zip(batch, vectors):
            cache[key] = vec
        _save_embedding_cache(cache_file, settings.embed_model, settings.embed_dim, cache)
        if delay_seconds > 0 and start + batch_size < len(pending):
            time.sleep(delay_seconds)

    out_dir = embeddings_output_dir(book)
    records = []
    for chunk in chunks:
        key = f"{settings.embed_model}:{settings.embed_dim}:{chunk.content_hash}"
        records.append(
            {
                "chunk_index": chunk.chunk_index,
                "content_hash": chunk.content_hash,
                "embedding": cache[key],
            }
        )
    out_file = out_dir / "embeddings.json"
    out_file.write_text(
        json.dumps(
            {
                "subject_id": book.subject_id,
                "book_id": book.book_id,
                "book_title": book.title,
                "book_slug": book.slug,
                "embed_model": settings.embed_model,
                "embed_dim": settings.embed_dim,
                "page_spec": manifest.get("page_spec"),
                "count": len(records),
                "updated_at": datetime.now(timezone.utc).isoformat(),
                "records": records,
            }
        ),
        encoding="utf-8",
    )
    return {
        "completed": True,
        "quota_exhausted": False,
        "embedded_count": len(records),
        "total_chunks": len(chunks),
        "out_file": str(out_file),
    }
