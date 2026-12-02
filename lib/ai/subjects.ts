/**
 * Static allowlist of subject IDs enabled for Murshid.
 * Keys must match `lib/data.json` `subjects` keys (e.g. 'history').
 * Intentionally empty until Phase 4 rollout.
 */
export const MURSHID_SUBJECTS: readonly string[] = [] as const;

export function isMurshidSubject(subjectId: string): boolean {
  return MURSHID_SUBJECTS.includes(subjectId);
}
