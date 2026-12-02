-- Set the vector dimension below equal to EMBED_DIM before running this migration.
create extension if not exists vector;
create extension if not exists pgcrypto;

create table books (
  id            uuid primary key default gen_random_uuid(),
  subject_id    text not null,                 -- matches keys of data.subjects (e.g. 'history')
  grade         int,
  title         text not null,
  drive_id      text,                          -- to build the "open book" link
  edition_year  int,
  version       int  not null default 1,       -- ingestion version of this book
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  unique (subject_id, title, version)
);

create table chunks (
  id              bigserial primary key,
  book_id         uuid not null references books(id) on delete cascade,
  unit            text,
  lesson          text,
  heading_path    text,                        -- e.g. 'الوحدة الأولى > الدرس الثاني > ...'
  pdf_page_start  int,                         -- physical PDF page index (1-based)
  pdf_page_end    int,
  printed_page    text,                        -- page number printed on the page, if detected
  kind            text not null check (kind in ('text','definition','worked_example','exercise')),
  content         text not null,               -- cleaned original text (shown/quoted)
  content_norm    text not null,               -- normalized text (used for keyword search)
  content_tsv     tsvector generated always as (to_tsvector('simple', content_norm)) stored,
  embedding       vector(768) not null,
  embedding_model text not null,
  created_at      timestamptz not null default now()
);

create index chunks_book_idx      on chunks (book_id);
create index chunks_tsv_idx       on chunks using gin (content_tsv);
create index chunks_embedding_idx on chunks using hnsw (embedding vector_cosine_ops);

create table qa_cache (
  id              bigserial primary key,
  subject_id      text not null,
  question_norm   text not null,
  prompt_version  text not null,
  answer          jsonb not null,              -- {text, citations[]}
  model           text,
  hits            int not null default 0,
  created_at      timestamptz not null default now(),
  unique (subject_id, question_norm, prompt_version)
);

create table usage_log (
  id             bigserial primary key,
  at             timestamptz not null default now(),
  subject_id     text,
  cache_hit      boolean not null default false,
  refused        boolean not null default false,
  refusal_kind   text,                         -- 'low_similarity' | 'model_declined' | null
  model          text,
  prompt_version text,
  tokens_in      int,
  tokens_out     int,
  latency_ms     int,
  top_similarity real,
  error_code     text
);

create table feedback (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  subject_id  text,
  question    text,
  answer      jsonb,
  note        text
);

create table rate_limits (
  key          text not null,                  -- hash(ip) || ':' || device_id
  window_start timestamptz not null,
  window_kind  text not null check (window_kind in ('minute','day')),
  count        int not null default 0,
  primary key (key, window_kind, window_start)
);
