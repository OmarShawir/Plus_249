-- hybrid_search v2: OR-based keyword leg + keyword coverage for the refusal guard.
--
-- Why: plainto_tsquery ANDs every word of the question, so natural questions
-- ("متى قامت الثورة المهدية؟") almost never match. The keyword leg now ORs the
-- question's lexemes and ranks by ts_rank_cd, and each row reports
-- keyword_coverage = share of the question's lexemes (3+ chars) found in the chunk.
-- The app treats high coverage as keyword evidence when semantic similarity is low.
--
-- Set p_query_embedding vector dimension equal to EMBED_DIM before running.

drop function if exists hybrid_search(text, text, vector, int, int, int);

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
    -- Parser-cleaned lexemes: punctuation is dropped, so the tsquery below is always valid.
    select array(
      select distinct l
      from unnest(tsvector_to_array(to_tsvector('simple', coalesce(p_query_text, '')))) as l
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
