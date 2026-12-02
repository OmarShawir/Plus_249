-- Hybrid search with Reciprocal Rank Fusion over normalized text + vector similarity.
-- Set p_query_embedding vector dimension equal to EMBED_DIM before running.
create or replace function hybrid_search(
  p_subject_id      text,
  p_query_text      text,          -- already normalized by the app
  p_query_embedding vector(768),
  p_candidates      int default 20,
  p_limit           int default 6,
  p_rrf_k           int default 60
)
returns table (
  id bigint, book_id uuid, unit text, lesson text, heading_path text,
  pdf_page_start int, pdf_page_end int, printed_page text, kind text,
  content text, similarity real, score real
)
language sql stable as $$
  with eligible as (
    select c.* from chunks c
    join books b on b.id = c.book_id
    where b.subject_id = p_subject_id and b.is_active
  ),
  semantic as (
    select e.id,
           1 - (e.embedding <=> p_query_embedding) as similarity,
           row_number() over (order by e.embedding <=> p_query_embedding) as rnk
    from eligible e
    order by e.embedding <=> p_query_embedding
    limit p_candidates
  ),
  keyword as (
    select e.id,
           row_number() over (order by ts_rank_cd(e.content_tsv, plainto_tsquery('simple', p_query_text)) desc) as rnk
    from eligible e
    where e.content_tsv @@ plainto_tsquery('simple', p_query_text)
    order by ts_rank_cd(e.content_tsv, plainto_tsquery('simple', p_query_text)) desc
    limit p_candidates
  ),
  fused as (
    select coalesce(s.id, k.id) as id,
           coalesce(1.0 / (p_rrf_k + s.rnk), 0) + coalesce(1.0 / (p_rrf_k + k.rnk), 0) as score,
           s.similarity
    from semantic s full outer join keyword k on k.id = s.id
  )
  select e.id, e.book_id, e.unit, e.lesson, e.heading_path,
         e.pdf_page_start, e.pdf_page_end, e.printed_page, e.kind, e.content,
         coalesce(f.similarity, 0)::real, f.score::real
  from fused f join eligible e on e.id = f.id
  order by f.score desc
  limit p_limit;
$$;

-- Rate-limit RPC (atomic increment, returns whether allowed).
create or replace function rl_hit(p_key text, p_per_minute int, p_per_day int)
returns table (allowed boolean, minute_count int, day_count int)
language plpgsql as $$
declare
  m_start timestamptz := date_trunc('minute', now());
  d_start timestamptz := date_trunc('day', now());
  m_cnt int; d_cnt int;
begin
  insert into rate_limits(key, window_kind, window_start, count)
    values (p_key, 'minute', m_start, 1)
    on conflict (key, window_kind, window_start) do update set count = rate_limits.count + 1
    returning count into m_cnt;
  insert into rate_limits(key, window_kind, window_start, count)
    values (p_key, 'day', d_start, 1)
    on conflict (key, window_kind, window_start) do update set count = rate_limits.count + 1
    returning count into d_cnt;
  return query select (m_cnt <= p_per_minute and d_cnt <= p_per_day), m_cnt, d_cnt;
end $$;

-- housekeeping (run on a schedule or manually): delete old windows
-- delete from rate_limits where window_start < now() - interval '2 days';
