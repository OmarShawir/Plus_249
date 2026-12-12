# Murshid runbook

How to deploy, operate and recover Murshid (مرشد), the textbook study assistant in +249.
Commands run from the repository root unless a step says `cd ingestion`. The Python
commands need the ingestion virtualenv (`ingestion/requirements.txt`).

## 1. Moving parts

| Part | Where | Notes |
|---|---|---|
| Chat UI | `components/molecules/ChatPanel.tsx` | Shown only when `NEXT_PUBLIC_MURSHID_ENABLED=true` **at build time** |
| API | `app/api/ask`, `app/api/feedback` | Node runtime, never cached by the service worker |
| AI provider | Gemini (answers + embeddings) | Free tier = low quota; paid tier required before public launch |
| Database | Supabase (`books`, `chunks`, `qa_cache`, `usage_log`, `feedback`, `rate_limits`) | Service role key only, server side |
| Ingestion | `ingestion/` (Python) | Offline; writes a new book version per load |

## 2. Environment variables

Set them in Vercel for **Preview** and **Production** separately. `.env.example` lists all of
them with comments. The ones that bite:

- `NEXT_PUBLIC_MURSHID_ENABLED` is inlined into the build. Changing it needs a **redeploy**.
- `LLM_MODEL` must be a model your key can use today (`gemini-2.5-flash` was retired for new
  users; we use `gemini-3.5-flash-lite`). A wrong model shows up as `UPSTREAM_LLM` on every answer.
- `EMBED_MODEL` / `EMBED_DIM` must match what the loaded chunks were embedded with. Changing
  either means a full re-ingestion (section 5).
- `PROMPT_VERSION` defaults to `v2`. An unknown value stops the API at startup on purpose.
- `SUPABASE_SERVICE_ROLE_KEY` and `GEMINI_API_KEY` must never get a `NEXT_PUBLIC_` prefix.

## 3. Deploy

1. Database first: run every file in `supabase/migrations/` in order (`0001` → `0007`) in the
   Supabase SQL editor. They are safe to re-run. New or restored projects need `0006` (grants).
2. Push the branch; Vercel builds a Preview. Check the build log shows `/[subjectId]` around
   3.6 kB and `/api/ask` as a dynamic (ƒ) route.
3. On the Preview URL: open a subject, the **مرشد** tab, ask one book question and one
   off-book question (it must answer «هذه المعلومة غير واردة في الكتاب المقرر.»).
4. Check the server logs contain an `"event":"ask.complete"` line for each question.
5. Promote to Production only after the pre-launch checklist (`docs/prelaunch-checklist.md`).

**Fast disable:** set `NEXT_PUBLIC_MURSHID_ENABLED=false` and redeploy, or use Vercel
*Instant Rollback* to the last deployment without Murshid. The rest of the site does not
depend on Murshid.

## 4. Rotate keys

| Key | Steps | Side effects |
|---|---|---|
| `GEMINI_API_KEY` | Create a new key in AI Studio → update Vercel (Preview + Production) and `.env.local` → redeploy → delete the old key | None |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Settings → API → roll the key → update Vercel and `.env.local` → redeploy | Requests fail with `UNAVAILABLE` between the roll and the redeploy; do it at a quiet hour |
| `RL_IP_SALT` | Generate a new long random string → update Vercel → redeploy | Everyone's rate-limit counters restart |

After any rotation: ask one question on the deployment and check `murshid_errors_daily`.

## 5. Re-ingest a book (new version)

Use this after fixing OCR/chunking, or when a new edition arrives. Old versions stay in the
database, so you can roll back.

```bash
cd ingestion
python -m murshid_ingest.cli extract --subject history --no-download   # resumes; OCR only missing pages
python -m murshid_ingest.cli clean   --subject history
python -m murshid_ingest.cli chunk   --subject history
python -m murshid_ingest.cli report  --subject history                 # review suspicious chunks + sample
python -m murshid_ingest.cli embed   --subject history                 # cached by content; only changed chunks cost quota
python -m murshid_ingest.cli load    --subject history --dry-run
python -m murshid_ingest.cli load    --subject history                 # new version, activated, answer cache cleared
cd .. && npm run eval -- --subject history                             # compare with the previous report
```

- `chunk` needs the approved structure `ingestion/data/structure/<book>.json` (status `APPROVED`).
- Pages Gemini refuses to transcribe (`RECITATION`) are skipped and listed under
  `blocked_pages` in the extract manifest; type them by hand into the page JSON if needed.
- If the eval got worse, roll back (section 6).

## 6. Roll back to a previous book version

```bash
cd ingestion
python -m murshid_ingest.cli versions --subject history               # lists versions, marks ACTIVE
python -m murshid_ingest.cli activate --subject history --version 1   # switch + clear cached answers
```

`activate` uses the `activate_book_version` database function, so the switch is a single
transaction, and it clears the subject's `qa_cache` so no answer quotes the other version.
Tested on 2026-12-11 (v2 → v1 → v2; answers followed the active version each time).

## 7. Provider busy or out of quota (`BUSY`)

**Symptoms:** students see «المرشد مشغول حالياً…» or «غير متاح مؤقتاً…»; `murshid_errors_daily`
shows `BUSY`; logs show `"event":"llm.failed"` with `"upstreamKind":"rate_limit"` or `"quota"`.

What the app already does: one quick retry for short errors; after 3 consecutive failures
(or any daily-quota error) a circuit breaker stops calling Gemini for at least 30 s (or as long
as Gemini asks) and answers `BUSY` immediately. The rest of the site is unaffected.

| Cause | Action |
|---|---|
| Per-minute limit (`rate_limit`) | Usually clears by itself. If it repeats daily, lower `RL_PER_MINUTE` or move to the paid tier |
| Daily quota (`quota`) | Free-tier daily quotas reset once a day (Pacific time). Until then Murshid answers `BUSY`. Long term: paid tier with a spend cap |
| Provider outage (`server`) | Wait; check the Gemini status page. Nothing to change in the app |
| Every answer fails with `UPSTREAM_LLM` (not `BUSY`) | Configuration: model retired or key invalid. Check `LLM_MODEL` / `GEMINI_API_KEY` |

## 8. Database unreachable (`UNAVAILABLE`)

Every request fails with `UNAVAILABLE` (the rate limiter fails closed so the AI is never called
unmetered). Most likely cause on the free plan: **Supabase paused the project after a week of
inactivity** (the project host stops resolving). Restore it from the Supabase dashboard, then
check that a table read works. If tables answer `permission denied`, run `0006`.

## 9. Monitoring (daily during the beta)

Run in the Supabase SQL editor:

```sql
select * from murshid_daily          order by day desc limit 14;  -- volume, refusal/error rate, p95, tokens
select * from murshid_errors_daily   order by day desc, n desc;   -- BUSY = quota pressure
select * from murshid_refusals_daily order by day desc;           -- guard vs model refusals
select * from murshid_feedback_detail order by at desc limit 50;  -- "wrong answer" reports with request data
select * from murshid_top_cached     order by hits desc limit 50; -- most repeated questions
```

Warning signs: `error_rate` above 0.05, `refusal_rate` jumping after a re-ingestion, `p95_ms`
above 10 000, a growing count of `BUSY`.

In Vercel logs, filter by `"event":"ask.complete"`. Every response carries an `X-Request-Id`
header; the same id is in `usage_log.request_id`, `feedback.request_id` and the log line.
Logs never contain the question text.

## 10. Turn student reports into eval questions

```bash
npm run feedback:export -- --subject history --since 2026-12-01
```

This writes `eval/questions/drafts/history-feedback-<date>.json` (gitignored: it holds real
student questions). For each draft: check the answer against the book; if it was really wrong,
fill `type`, `expected_points`, `expected_pages` (printed pages), delete `_review`, give it a new
id and move it into `eval/questions/history.json`. Discard reports where the answer was right.
Re-run `npm run eval` after prompt, model or ingestion changes.

## 11. Data retention

Proposed, pending the owner's decision (see the pre-launch checklist):

```sql
delete from usage_log   where at < now() - interval '90 days';
delete from feedback    where at < now() - interval '12 months';
delete from rate_limits where window_start < now() - interval '2 days';
```

`qa_cache` is cleared automatically on every `load` / `activate`.
