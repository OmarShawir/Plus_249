"""Configuration, paths, and environment loading for murshid_ingest."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


INGESTION_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = INGESTION_DIR.parent
DATA_JSON_PATH = REPO_ROOT / "lib" / "data.json"
DATA_DIR = INGESTION_DIR / "data"
RAW_DIR = DATA_DIR / "raw"
TEXT_DIR = DATA_DIR / "text"
CLEAN_DIR = DATA_DIR / "clean"
STRUCTURED_DIR = DATA_DIR / "structured"
CHUNKS_DIR = DATA_DIR / "chunks"
EMBEDDINGS_DIR = DATA_DIR / "embeddings"
REPORTS_DIR = DATA_DIR / "reports"


def load_env() -> None:
    """Load .env.local from repo root without overriding already-set env vars."""
    try:
        from dotenv import load_dotenv
    except ImportError as exc:
        raise RuntimeError(
            "python-dotenv is required. Run: pip install -r ingestion/requirements.txt"
        ) from exc

    candidates = [
        Path.cwd() / ".env.local",
        REPO_ROOT / ".env.local",
    ]
    seen: set[Path] = set()
    for candidate in candidates:
        resolved = candidate.resolve()
        if resolved in seen:
            continue
        seen.add(resolved)
        if resolved.is_file():
            load_dotenv(resolved, override=False)


def get_env_str(name: str, default: str | None = None) -> str | None:
    val = os.environ.get(name)
    if val is None:
        return default
    trimmed = val.strip()
    return trimmed if trimmed else default


def require_env_str(name: str) -> str:
    val = get_env_str(name)
    if not val:
        raise RuntimeError(
            f"Missing required environment variable '{name}'. "
            "Set it in .env.local or your shell environment."
        )
    return val


def get_env_int(name: str, default: int) -> int:
    raw = get_env_str(name)
    if raw is None:
        return default
    try:
        val = int(raw)
    except ValueError as exc:
        raise RuntimeError(f"Environment variable '{name}' must be an integer.") from exc
    if val <= 0:
        raise RuntimeError(f"Environment variable '{name}' must be positive.")
    return val


@dataclass(frozen=True)
class OcrSettings:
    api_key: str
    vision_model: str


@dataclass(frozen=True)
class EmbedSettings:
    api_key: str
    embed_model: str
    embed_dim: int


@dataclass(frozen=True)
class SupabaseSettings:
    url: str
    service_role_key: str


def get_ocr_settings() -> OcrSettings:
    load_env()
    return OcrSettings(
        api_key=require_env_str("GEMINI_API_KEY"),
        vision_model=require_env_str("GEMINI_VISION_MODEL"),
    )


def get_embed_settings() -> EmbedSettings:
    load_env()
    return EmbedSettings(
        api_key=require_env_str("GEMINI_API_KEY"),
        embed_model=require_env_str("EMBED_MODEL"),
        embed_dim=get_env_int("EMBED_DIM", 768),
    )


def get_supabase_settings() -> SupabaseSettings:
    load_env()
    return SupabaseSettings(
        url=require_env_str("SUPABASE_URL"),
        service_role_key=require_env_str("SUPABASE_SERVICE_ROLE_KEY"),
    )
