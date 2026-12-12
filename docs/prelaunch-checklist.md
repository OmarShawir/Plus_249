# Murshid pre-launch checklist

Every item must be ✅ before Murshid is switched on in Production. Status as of 2026-12-11
(closed-beta preparation). ✅ done · ⚠️ partly done · ❌ not done.

| # | Item | Status | Evidence / what is missing | Owner action |
|---|---|:---:|---|---|
| 1 | Paid AI tier configured, provider spend cap and alerts set | ❌ | Running on the Gemini free tier. Today's tests used up the daily quota after ~120 requests. Plan decision D5: paid tier is a launch gate | Enable billing on the Gemini key, set a monthly spend cap and a budget alert |
| 2 | Rate limits tuned from beta data | ❌ | Current values: 5 questions/minute, 30/day per device. No beta data yet | After the beta, set `RL_PER_MINUTE` / `RL_PER_DAY` from `murshid_daily` |
| 3 | Eval targets met on the current prompt/model/threshold | ⚠️ | Book v2, `gemini-3.5-flash-lite`, v1 prompt text with the 3,600-character chunk cap (the cap is now part of v2), threshold 0.55: recall@6 100%, correct refusal 100%, false refusal 4.1%, citation correctness 100% ✅. Faithfulness 81% vs 95% target ❌: answers were accurate but shorter than the draft `expected_points`. Full v2 (adds the dialect rule) only spot-checked on 6 questions, all correct (quota) | Review `expected_points` in `eval/questions/history.json`, then `npm run eval` on v2 |
| 4a | Privacy notice live | ⚠️ | `components/atoms/MurshidPrivacyNote.tsx`, under the chat input; checked at 360 px in light and dark mode. Live once deployed | Read the text; it says questions go to Google Gemini. **On the free tier Google may use the data to improve its products**; move to the paid tier (item 1) before students use it widely |
| 4b | Log retention decided | ❌ | Proposal in `docs/runbook.md` §11: `usage_log` 90 days, `feedback` 12 months, `rate_limits` 2 days, `qa_cache` cleared on every book version | Decide, then schedule the SQL (manual monthly, or Supabase `pg_cron`) |
| 5 | Rollback tested (previous book version reactivation) | ✅ | 2026-12-11: `activate --version 1` then `--version 2`; answers cited v1 chunks, then v2 chunks; cache cleared each time | — |
| 6 | Murshid disabled flag tested (site works with it off) | ✅ | Production build with the flag off: `/[subjectId]` 3.56 kB / 115 kB first load (same as before Murshid), no مرشد tab on `/history`, `POST /api/ask` → `503 DISABLED` | — |
| 7 | Service worker does not cache `/api/*` in production | ✅ | Generated `public/sw.js` registers `/api/*` as `NetworkOnly` for POST and GET, before the other runtime routes | — |
| 8 | Source/permission for textbooks documented in `docs/decisions.md` | ⚠️ | `decisions.md` records the source (official textbooks on the +249 Google Drive). It does not record permission to send book text to a third-party AI. Gemini refused one appendix page as `RECITATION` (copyright-protected text) | Confirm and write down the right to process the books this way |

## Also required before Production

| Item | Status | Notes |
|---|:---:|---|
| Migrations `0001`–`0007` applied to the production database | ✅ (current project) | Re-check if Production uses a different Supabase project |
| Vercel env vars set for Preview and Production | ❌ | Including `LLM_MODEL=gemini-3.5-flash-lite` (the old `gemini-2.5-flash` is retired) |
| Supabase project will not auto-pause | ❌ | Free projects pause after a week without activity (it happened once already). Paid plan or regular traffic |
| Closed beta run (10–20 students, 2–3 teachers) | ❌ | Preview link, daily check of `murshid_daily` and `murshid_feedback_detail` |
| Runbook reviewed by the owner | ❌ | `docs/runbook.md` |
