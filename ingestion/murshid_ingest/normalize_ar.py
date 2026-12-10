"""Arabic text normalization shared with lib/ai/normalize-ar.ts (Section 10)."""

from __future__ import annotations

import re
import unicodedata

_TASHKEEL_AND_TATWEEL_RE = re.compile(r"[\u0640\u064B-\u065F\u0670]")
_ALEF_FORMS_RE = re.compile(r"[\u0622\u0623\u0625\u0671]")
_ALEF_MAQSURA_RE = re.compile(r"\u0649")
_MULTI_WHITESPACE_RE = re.compile(r"\s+")

_DIGIT_TRANSLATION = str.maketrans(
    {
        **{chr(0x0660 + i): str(i) for i in range(10)},  # Arabic-Indic ٠-٩
        **{chr(0x06F0 + i): str(i) for i in range(10)},  # Persian ۰-۹
    }
)


def normalize_arabic(text: str) -> str:
    """Normalize Arabic and mixed study text for keyword search and cache keys.

    Mirrors `normalizeArabic` in `lib/ai/normalize-ar.ts`:
    1. Unicode NFKC
    2. Remove tashkeel (U+064B-U+065F, U+0670) and tatweel (U+0640)
    3. Normalize Alef forms (أ إ آ ٱ -> ا)
    4. Normalize ى -> ي (keep ة intact)
    5. Map Arabic-Indic (٠-٩) and Persian (۰-۹) digits to ASCII 0-9
    6. Collapse whitespace, trim, and lowercase Latin letters
    7. Preserve math/chemistry symbols and Latin formulae
    """
    normalized = unicodedata.normalize("NFKC", text)
    normalized = _TASHKEEL_AND_TATWEEL_RE.sub("", normalized)
    normalized = _ALEF_FORMS_RE.sub("\u0627", normalized)
    normalized = _ALEF_MAQSURA_RE.sub("\u064A", normalized)
    normalized = normalized.translate(_DIGIT_TRANSLATION)
    normalized = _MULTI_WHITESPACE_RE.sub(" ", normalized).strip().lower()
    return normalized
