"""Gemini Vision OCR adapter for scanned textbook pages."""

from __future__ import annotations

import random
import re
import sys
import time

UNCLEAR_MARKER = "[غير واضح]"
IMAGE_MARKER = "[صورة]"
MAP_MARKER = "[خريطة]"

OCR_PROMPT = """انسخ كل النص المطبوع في هذه الصفحة حرفياً كما هو بالضبط.

التعليمات الصارمة:
1. لا تلخّص، لا تصحّح الأخطاء الإملائية أو النحوية، ولا تُكمل أي جملة ناقصة.
2. حافظ على التواريخ والأرقام (العربية أو الهندية كما وردت) والأسماء والمصطلحات كما هي بالضبط.
3. إذا كانت هناك كلمة أو عبارة غير واضحة أو مطموسة، اكتب مكانها [غير واضح] ولا تخمّن.
4. حافظ على العناوين وترتيب الفقرات كما تظهر في الصفحة.
5. حافظ على رقم الصفحة المطبوع إن وُجد في الصفحة.
6. تجاهل الصور والرسومات والخرائط ولا تصف محتواها؛ اكتب مكانها [صورة] أو [خريطة] فقط (مع نسخ التسمية التوضيحية المطبوعة تحتها إن وُجدت).
7. أخرج النص المنسوخ فقط بدون أي مقدمات أو تعليقات أو علامات تنسيق برمجية."""


class QuotaExhaustedError(RuntimeError):
    """Raised when Gemini OCR hits 429 / quota exhaustion after retries."""


class OcrBlockedError(RuntimeError):
    """Raised when Gemini refuses to transcribe a page (e.g. RECITATION, SAFETY).

    Retrying gives the same result, so the caller should skip the page.
    """

    def __init__(self, reason: str) -> None:
        super().__init__(f"Gemini blocked the transcription (finish_reason={reason}).")
        self.reason = reason


_BLOCKING_FINISH_REASONS = {"RECITATION", "SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII"}


def blocked_reason(response: object) -> str | None:
    """Return the block reason when Gemini declined to answer, else None."""
    feedback = getattr(response, "prompt_feedback", None)
    block = getattr(feedback, "block_reason", None) if feedback is not None else None
    if block:
        return str(getattr(block, "name", block))
    for cand in getattr(response, "candidates", None) or []:
        reason = getattr(cand, "finish_reason", None)
        name = str(getattr(reason, "name", reason or ""))
        if name in _BLOCKING_FINISH_REASONS:
            return name
    return None


def _extract_retry_after_seconds(exc: Exception) -> float | None:
    resp = getattr(exc, "response", None)
    headers = getattr(resp, "headers", None)
    if headers and hasattr(headers, "get"):
        val = headers.get("retry-after") or headers.get("Retry-After")
        if val:
            try:
                return max(0.0, float(val))
            except ValueError:
                pass
    match = re.search(r"retry\s*(?:in|after)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*s", str(exc), re.I)
    if match:
        try:
            return max(0.0, float(match.group(1)))
        except ValueError:
            pass
    return None


def is_quota_or_rate_error(exc: Exception) -> bool:
    code = getattr(exc, "code", None)
    status = str(getattr(exc, "status", "") or "").upper()
    msg = str(exc).lower()
    if code == 429:
        return True
    if "resource_exhausted" in status:
        return True
    if any(tok in msg for tok in ("429", "resource exhausted", "resource_exhausted", "quota", "rate limit")):
        return True
    return False


def is_transient_error(exc: Exception) -> bool:
    code = getattr(exc, "code", None)
    status = str(getattr(exc, "status", "") or "").upper()
    msg = str(exc).lower()
    if code in (500, 502, 503, 504):
        return True
    if "unavailable" in status or "internal" in status:
        return True
    if any(tok in msg for tok in ("503", "502", "504", "temporarily unavailable", "timeout")):
        return True
    return False


def create_gemini_client(api_key: str) -> object:
    try:
        from google import genai
    except ImportError as exc:
        raise RuntimeError(
            "google-genai is required. Run: pip install -r ingestion/requirements.txt"
        ) from exc
    return genai.Client(api_key=api_key)


def transcribe_page_image(
    client: object,
    model: str,
    png_bytes: bytes,
    api_key_for_redaction: str = "",
    max_retries: int = 5,
    base_delay: float = 2.0,
) -> str:
    """Transcribe a single PNG page with Gemini Vision using temperature=0."""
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
                reason = blocked_reason(response)
                if reason:
                    raise OcrBlockedError(reason)
                raise RuntimeError("Gemini returned an empty transcription.")
            return text
        except OcrBlockedError:
            raise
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

            retry_after = _extract_retry_after_seconds(exc)
            exp_delay = base_delay * (2**attempt) + random.uniform(0.0, 1.0)
            wait_s = min(max(exp_delay, retry_after or 0.0), 120.0)
            print(
                f"  [backoff] OCR rate-limited/transient error "
                f"(attempt {attempt + 1}/{max_retries + 1}); waiting {wait_s:.1f}s...",
                file=sys.stderr,
            )
            time.sleep(wait_s)

    assert last_exc is not None
    raise QuotaExhaustedError(str(last_exc))
