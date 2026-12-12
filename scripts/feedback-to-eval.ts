/**
 * Turn student "wrong answer" reports into DRAFT eval questions for owner review (Phase 7).
 *
 *   npm run feedback:export -- --subject history --since 2026-12-01
 *
 * Reads the `murshid_feedback_detail` view (0007_observability.sql) with the service role
 * key from .env.local and writes eval/questions/drafts/<subject>-feedback-<date>.json.
 * The drafts folder is gitignored because it holds real student questions.
 *
 * Review protocol (owner):
 *   1. Check each report against the book: was the answer really wrong?
 *   2. For confirmed problems, fill `type`, `expected_points`, `expected_pages` (printed
 *      pages), remove the `_review` block, and move the entry into
 *      eval/questions/<subject>.json with a new id.
 *   3. Discard reports where the answer was correct.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadEnvConfig } from '@next/env';
import { createClient } from '@supabase/supabase-js';

interface FeedbackDetail {
  at: string;
  subject_id: string | null;
  question: string | null;
  note: string | null;
  answer: { text?: string; citations?: Array<{ page?: string; lesson?: string }> } | null;
  request_id: string | null;
  model: string | null;
  prompt_version: string | null;
  top_similarity: number | null;
}

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

/** Map one report to a draft question in the eval format, plus review context. */
export function toDraft(row: FeedbackDetail, index: number) {
  const pages = (row.answer?.citations ?? []).map((c) => c.page).filter(Boolean);
  return {
    id: `fb-${(row.request_id ?? String(index)).slice(0, 8)}`,
    question: (row.question ?? '').trim(),
    type: 'explanation',
    should_refuse: false,
    expected_points: [] as string[],
    expected_pages: [] as number[],
    _review: {
      reported_at: row.at,
      student_note: row.note,
      answer_given: row.answer?.text ?? null,
      cited_pages: pages,
      model: row.model,
      prompt_version: row.prompt_version,
      top_similarity: row.top_similarity,
      request_id: row.request_id,
    },
  };
}

async function main(): Promise<number> {
  loadEnvConfig(process.cwd(), true);
  const args = process.argv.slice(2);
  const subject = arg(args, '--subject') ?? 'history';
  const since = arg(args, '--since');

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env.local');
    return 2;
  }
  const client = createClient(url, key, { auth: { persistSession: false } });

  let query = client
    .from('murshid_feedback_detail')
    .select('*')
    .eq('subject_id', subject)
    .order('at', { ascending: true });
  if (since) query = query.gte('at', since);
  const { data, error } = await query;
  if (error) {
    console.error(`Could not read feedback: ${error.message}`);
    return 1;
  }

  const rows = (data ?? []) as FeedbackDetail[];
  if (rows.length === 0) {
    console.log(`No feedback for "${subject}"${since ? ` since ${since}` : ''}.`);
    return 0;
  }

  const outDir = path.join('eval', 'questions', 'drafts');
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const outPath = path.join(outDir, `${subject}-feedback-${stamp}.json`);
  writeFileSync(outPath, `${JSON.stringify(rows.map(toDraft), null, 2)}\n`);
  console.log(`Wrote ${rows.length} draft question(s) to ${outPath}. Review them before adding to the eval set.`);
  return 0;
}

if (process.argv[1] && /feedback-to-eval/.test(process.argv[1])) {
  main().then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    }
  );
}
