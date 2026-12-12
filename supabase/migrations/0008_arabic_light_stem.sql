-- Light Arabic prefix stemming for keyword search (Phase 6, item 1: retrieval tuning).
--
-- Why: the 'simple' text-search config keeps attached prefixes, so a question word like
-- «للأمناء» never matched «أمناء» in the book, and the most distinctive word of a question
-- was lost. Found in manual testing: «أكمل: عين المهدي ...... رئيساً للأمناء بعد تحرير الخرطوم»
-- did not retrieve the answer (printed pages 40-41).
--
-- ar_light_stem strips one leading prefix (وال بال كال فال لل ال) from every word that keeps
-- at least 3 letters. It is applied to both sides: chunks.content_tsv and the question.
-- Input is already normalized by the app/ingestion (أ/إ/آ -> ا, no diacritics).
--
-- Safe to re-run. No re-ingestion needed: content_tsv is a generated column.
--
-- To undo: re-run 0005 and recreate content_tsv as to_tsvector('simple', content_norm).

create or replace function ar_light_stem(p text)
returns text
language sql
immutable
parallel safe
as $$
  select regexp_replace(coalesce(p, ''), '(^|\s)(وال|بال|كال|فال|لل|ال)(\S{3,})', '\1\3', 'g')
$$;

drop index if exists chunks_tsv_idx;
alter table chunks drop column if exists content_tsv;
alter table chunks
  add column content_tsv tsvector
  generated always as (to_tsvector('simple', ar_light_stem(content_norm))) stored;
create index chunks_tsv_idx on chunks using gin (content_tsv);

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
  content text, similarity real, score real, keyword_coverage real
)
language sql stable as $$
  with lex as (
    -- Same light stemming as chunks.content_tsv, so «للأمناء» matches «أمناء».
    -- Parser-cleaned lexemes: punctuation is dropped, so the tsquery below is always valid.
    select array(
      select distinct l
      from unnest(tsvector_to_array(to_tsvector('simple', ar_light_stem(coalesce(p_query_text, ''))))) as l
      where char_length(l) >= 3
    ) as words
  ),
  q as (
    select case
             when cardinality(words) = 0 then null
             else to_tsquery('simple', array_to_string(
                    array(select quote_literal(w) from unnest(words) as w), ' | '))
           end as tsq,
           words
    from lex
  ),
  eligible as (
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
           row_number() over (order by ts_rank_cd(e.content_tsv, q.tsq) desc) as rnk
    from eligible e, q
    where q.tsq is not null and e.content_tsv @@ q.tsq
    order by ts_rank_cd(e.content_tsv, q.tsq) desc
    limit p_candidates
  ),
  fused as (
    select coalesce(s.id, k.id) as id,
           coalesce(1.0 / (p_rrf_k + s.rnk), 0) + coalesce(1.0 / (p_rrf_k + k.rnk), 0) as score,
           s.similarity
    from semantic s full outer join keyword k on k.id = s.id
  ),
  top as (
    select f.* from fused f order by f.score desc limit p_limit
  )
  select e.id, e.book_id, e.unit, e.lesson, e.heading_path,
         e.pdf_page_start, e.pdf_page_end, e.printed_page, e.kind, e.content,
         -- keyword-only rows have no semantic rank: compute their similarity directly
         coalesce(t.similarity, 1 - (e.embedding <=> p_query_embedding))::real,
         t.score::real,
         coalesce((
           select count(*)::real / nullif(cardinality(q.words), 0)
           from unnest(q.words) as w
           where e.content_tsv @@ to_tsquery('simple', quote_literal(w))
         ), 0)::real
  from top t
  join eligible e on e.id = t.id
  cross join q
  order by t.score desc;
$$;

grant execute on function ar_light_stem(text) to service_role;
grant execute on function hybrid_search(text, text, vector, int, int, int) to service_role;

notify pgrst, 'reload schema';
