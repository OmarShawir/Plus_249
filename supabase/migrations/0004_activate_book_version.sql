-- Atomically switch the active version of a book (Phase 2: versioned load).
-- Activates p_book_id and deactivates every other version with the same
-- (subject_id, title) in one transaction. Older versions are never deleted.
create or replace function activate_book_version(p_book_id uuid)
returns void
language plpgsql as $$
declare
  v_subject text;
  v_title   text;
begin
  select subject_id, title into v_subject, v_title
  from books where id = p_book_id
  for update;

  if not found then
    raise exception 'activate_book_version: book % not found', p_book_id;
  end if;

  update books
     set is_active = (id = p_book_id)
   where subject_id = v_subject
     and title = v_title;
end $$;

-- Server-side only: callable with the service role key, never by anon/authenticated.
revoke all on function activate_book_version(uuid) from public, anon, authenticated;
