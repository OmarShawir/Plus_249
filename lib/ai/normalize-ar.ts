const TASHKEEL_AND_TATWEEL_RE = /[\u0640\u064B-\u065F\u0670]/g;
const ALEF_FORMS_RE = /[\u0622\u0623\u0625\u0671]/g;
const ALEF_MAQSURA_RE = /\u0649/g;
const ARABIC_INDIC_DIGITS_RE = /[\u0660-\u0669]/g;
const PERSIAN_DIGITS_RE = /[\u06F0-\u06F9]/g;
const MULTI_WHITESPACE_RE = /\s+/g;

/**
 * Normalize Arabic and mixed study text for keyword search and cache keys.
 * Mirrors the rules in `ingestion/murshid_ingest/normalize_ar.py` (Section 10).
 * Keeps `ة` intact and preserves math/chemistry symbols and Latin formulae.
 */
export function normalizeArabic(input: string): string {
  return input
    .normalize('NFKC')
    .replace(TASHKEEL_AND_TATWEEL_RE, '')
    .replace(ALEF_FORMS_RE, '\u0627')
    .replace(ALEF_MAQSURA_RE, '\u064A')
    .replace(ARABIC_INDIC_DIGITS_RE, (ch) =>
      String(ch.charCodeAt(0) - 0x0660)
    )
    .replace(PERSIAN_DIGITS_RE, (ch) => String(ch.charCodeAt(0) - 0x06f0))
    .replace(MULTI_WHITESPACE_RE, ' ')
    .trim()
    .toLowerCase();
}
