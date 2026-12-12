-- Observability (Phase 6, item 7): request correlation + dashboard views.
--
-- request_id is the X-Request-Id returned with every /api/ask response. It joins a
-- student's feedback to the usage_log row (model, prompt version, similarity, latency)
-- and to the server log line `"event":"ask.complete"`.
--
-- Views use security_invoker so they never bypass RLS: only the service role
-- (granted in 0006) can read them; anon and authenticated have no access.
--
-- Safe to re-run.

alter table usage_log add column if not exists request_id text;
alter table feedback  add column if not exists request_id text;

create index if not exists usage_log_at_idx         on usage_log (at desc);
create index if not exists usage_log_request_id_idx on usage_log (request_id);

-- Daily volume, cache hit, refusal and error rates, latency, tokens (per subject).
create or replace view murshid_daily
with (security_invoker = true) as
select
  date_trunc('day', at)::date                                        as day,
  subject_id,
  count(*)                                                           as requests,
  round(avg(cache_hit::int)::numeric, 3)                             as cache_hit_rate,
  round(avg(refused::int)::numeric, 3)                               as refusal_rate,
  round(avg((error_code is not null and error_code <> 'no_citation')::int)::numeric, 3) as error_rate,
  percentile_cont(0.5)  within group (order by latency_ms)::int      as p50_ms,
  percentile_cont(0.95) within group (order by latency_ms)::int      as p95_ms,
  coalesce(sum(tokens_in), 0)                                        as tokens_in,
  coalesce(sum(tokens_out), 0)                                       as tokens_out
from usage_log
group by 1, 2;

-- Errors per day and code (BUSY = provider rate limit/quota, the first launch risk).
create or replace view murshid_errors_daily
with (security_invoker = true) as
select date_trunc('day', at)::date as day, error_code, count(*) as n
from usage_log
where error_code is not null
group by 1, 2;

-- Why questions were refused: guard (low_similarity) vs the model (model_declined).
create or replace view murshid_refusals_daily
with (security_invoker = true) as
select date_trunc('day', at)::date as day, subject_id, refusal_kind, count(*) as n
from usage_log
where refused
group by 1, 2, 3;

-- Negative feedback joined with the request that produced the answer.
create or replace view murshid_feedback_detail
with (security_invoker = true) as
select
  f.at, f.subject_id, f.question, f.note, f.answer,
  f.request_id, u.model, u.prompt_version, u.top_similarity, u.latency_ms, u.cache_hit
from feedback f
left join usage_log u on u.request_id = f.request_id and f.request_id is not null;

-- Most reused cached answers.
create or replace view murshid_top_cached
with (security_invoker = true) as
select subject_id, question_norm, prompt_version, hits, created_at
from qa_cache;

grant select on murshid_daily, murshid_errors_daily, murshid_refusals_daily,
                murshid_feedback_detail, murshid_top_cached to service_role;

notify pgrst, 'reload schema';
