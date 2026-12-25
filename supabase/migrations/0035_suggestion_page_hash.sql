-- Housing Navigator: remember which page a rejected waitlist suggestion was about.
--
-- The waitlist checker suggests a status change and a person approves or
-- rejects it in /admin/review. Until now a rejected suggestion came back on
-- the next check, because the checker did not know that a person had already
-- said no to the same page.
--
-- This migration adds one column: waitlist_status_suggestions.page_hash. The
-- checker stores there the hash of the page text it read (the same hash as
-- waitlists.check_page_hash, migration 0032). Before it writes a new
-- suggestion, it looks at the newest rejected one. Same page hash, same
-- recorded status and same suggested status: it does not ask again. It writes
-- a log row with the reason 'rejected_before'.
--
-- What does not change:
--   * No row is updated. Old suggestions keep page_hash null and never match.
--   * No status changes, so no trigger runs and no email is sent.
--   * Who can read or write. The table grants of 0012 and 0016 cover every
--     column: admins read through the row policy, only the service role writes.
--   * The review function (0023). It does not name its columns one by one.
--
-- Order: apply this migration first, then deploy check-waitlist-status. The
-- new function code writes this column.
--
-- Additive and safe to run twice.
begin;

alter table public.waitlist_status_suggestions
  add column if not exists page_hash text;

comment on column public.waitlist_status_suggestions.page_hash is
  'Hash of the page text the checker read for this suggestion. A rejected suggestion with the same hash is not suggested again.';

notify pgrst, 'reload schema';
commit;
