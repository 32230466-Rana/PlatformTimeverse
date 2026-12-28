-- Two indexes for the Wish Tree lists, added only because they were measured.
--
-- Measured on an isolated database with 100,000 wishes and 300,000 contributions
-- (EXPLAIN ANALYZE, best of 3, ms before -> after):
--   wish_list, newest first, page 1        854 -> 3.6   (602,958 -> 1,105 buffers read)
--   wish_list, status COMPLETED            515 -> 3.3
--   wish_list, status FUNDRAISING           33 -> 3.8
--   wishes_due (worker)                     20 -> 4.4
--   wish_my_contributions (one donor)       23 -> 2.8
--   wish_list "mine"                       4.2 -> 3.6   (unchanged: already used user_id indexes)
-- Without wish_newest the list read and sorted every wish before returning 20; without
-- donor_history a donor's list read every contribution.
-- Cost: about 4 MB (wish_newest) and 17 MB (donor_history) at this size, and one extra index entry per new wish or contribution.
-- Not added (no measured benefit): indexes for bookings, the wallet ledger (already covered by
-- "ledger") or the worker's due-lists (already covered by raise_due, spend_due, request_due ...).
-- Deep paging (offset 50,000) only improves 891 -> 384 ms; paging depth is a separate decision.

SET search_path = tv, pg_catalog, public;

CREATE INDEX wish_newest ON wish_requests (created_at DESC, id);
CREATE INDEX donor_history ON wish_contributions (donor_id, created_at DESC, id);
