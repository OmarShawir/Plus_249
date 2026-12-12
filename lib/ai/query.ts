/**
 * Retrieval-only rewriting of the student's question (deterministic, no LLM).
 *
 * Students copy exercise and exam formats: «أكمل: عين المهدي ...... رئيساً للأمناء».
 * The instruction words and the blank markers carry no meaning for search and pull the
 * query towards unrelated text, so they are removed before embedding and keyword search.
 * The original question is still what the model sees and answers.
 */

/** Leading instructions of fill-in-the-blank items. */
const FILL_IN_PREFIX_RE =
  /^\s*(?:[0-9٠-٩]+\s*[-.)/]\s*)?(?:أكمل|اكمل|إملأ|املأ|املا|إملا)(?:\s+(?:الفراغ(?:ات)?|ما\s+يلي|الآتي|الاتي|العبارة|العبارات|الجملة|الجمل))*(?:\s+(?:ب|بال)?(?:الكلمة|الكلمات|العبارة)\s+(?:المناسبة|الصحيحة))?\s*[:：]?\s*/;

/** Blank markers: runs of dots (ASCII or Arabic), ellipsis, underscores, empty brackets. */
const BLANK_RE = /(?:[.۔]{2,}|…+|_{2,}|\(\s*\)|\[\s*\])/g;

/** True when the question looks like a fill-in-the-blank item. */
export function isFillInQuestion(question: string): boolean {
  BLANK_RE.lastIndex = 0;
  return FILL_IN_PREFIX_RE.test(question) || BLANK_RE.test(question);
}

/** Text used for retrieval: instructions and blanks removed, spaces collapsed. */
export function retrievalQuery(question: string): string {
  const cleaned = question.replace(FILL_IN_PREFIX_RE, ' ').replace(BLANK_RE, ' ').replace(/\s+/g, ' ').trim();
  // Never return an empty query: fall back to the original text.
  return cleaned.length >= 3 ? cleaned : question.trim();
}
