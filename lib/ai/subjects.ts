/**
 * Static allowlist of subject IDs enabled for Murshid.
 * Keys must match `lib/data.json` `subjects` keys.
 * A subject is added only after its book is indexed and reviewed; the
 * NEXT_PUBLIC_MURSHID_ENABLED flag still gates the whole feature.
 */
export const MURSHID_SUBJECTS: readonly string[] = ['history'] as const;

export function isMurshidSubject(subjectId: string): boolean {
  return MURSHID_SUBJECTS.includes(subjectId);
}
