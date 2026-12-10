/**
 * Client-safe Murshid constants (no env access, no server imports).
 * MAX_QUESTION_CHARS mirrors the server default; the server still validates.
 */
export const MURSHID_MAX_QUESTION_CHARS = 600;

/** How many exchanges the chat keeps in memory (nothing is persisted in the MVP). */
export const MURSHID_MAX_EXCHANGES = 10;

export const MURSHID_DEVICE_ID_KEY = 'murshid_device_id';

/** Static example questions shown in the empty state, per enabled subject. */
export const MURSHID_EXAMPLE_QUESTIONS: Readonly<Record<string, readonly string[]>> = {
  history: [
    'ما أسباب قيام الثورة المهدية؟',
    'ما نتائج معركة شيكان؟',
    'ما المقصود باتفاقية الحكم الثنائي ١٨٩٩م؟',
  ],
};

export const MURSHID_DISCLAIMER = 'يجيب مرشد من الكتاب المدرسي فقط، وقد يخطئ. راجع الكتاب للتأكد.';

/** Whether the Murshid tab is shown. The flag is inlined at build time. */
export function isMurshidTabEnabled(): boolean {
  return process.env.NEXT_PUBLIC_MURSHID_ENABLED === 'true';
}
