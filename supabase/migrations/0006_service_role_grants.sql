-- Explicit privileges for the server-side service role.
--
-- Why: earlier migrations relied on Supabase's old default privileges, which granted
-- every new table and function in `public` to the API roles automatically. Newer and
-- restored projects no longer do this, so the service role got "permission denied"
-- (42501) on every table. All Murshid access goes through the server with the service
-- role key; anon and authenticated stay without any grants, and RLS stays enabled.
--
-- Safe to re-run.

grant usage on schema public to service_role;

grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- Objects created by later migrations get the same privileges.
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;

-- Make PostgREST see new functions (e.g. activate_book_version) without a restart.
notify pgrst, 'reload schema';
