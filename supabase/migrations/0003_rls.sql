alter table books       enable row level security;
alter table chunks      enable row level security;
alter table qa_cache    enable row level security;
alter table usage_log   enable row level security;
alter table feedback    enable row level security;
alter table rate_limits enable row level security;
-- No public policies: all access goes through the server using the service role key.
-- Do NOT create anon-readable policies for these tables.
