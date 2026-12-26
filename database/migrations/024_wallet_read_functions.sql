-- TV-22: read-only wallet functions for the API role (tv_runtime).
--
-- PROVISIONAL NUMBER. This file is 016 only so the migration runner (which needs
-- contiguous numbers) accepts it next to the unmerged TV-18 file. Before merge:
--   * Jineen's 015_auth_completion.sql (+8 functions) keeps 015.
--   * TV-18 (5 functions) becomes 016_runtime_wallet_booking_wish_access.sql.
--   * This file is renamed 017_wallet_read_functions.sql (+2 functions).
--   * backend/migrate.mjs expects functions:47 (32 + 8 + 5 + 2).
-- Renaming is safe only while none of these files has been applied to a shared
-- database, because the runner stores a hash per file name.
--
-- The balance already excludes reserved credit: post() subtracts a booking's
-- reservation from wallets.balance_minutes when it is created. Nothing here
-- subtracts it again, and nothing here changes a balance.

SET search_path = tv, pg_catalog, public;

-- Available balance, in minutes, for one active user.
CREATE FUNCTION wallet_balance(u uuid)
RETURNS bigint
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
    available bigint;
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    PERFORM require(EXISTS (SELECT FROM users AS usr WHERE usr.id = u AND usr.is_active), 'disabled');

    SELECT balance_minutes INTO available FROM wallets WHERE user_id = u;
    PERFORM require(FOUND, 'wallet');

    RETURN available;
END;
$$;

-- One page of the user's own ledger, newest first. Like wallet_balance, it raises 'wallet'
-- when the user has no wallet row, so both endpoints answer 404 in that case.
-- Columns are qualified with aliases because RETURNS TABLE names act as variables here.
-- lim is capped at 101 so the API can ask for one extra row to learn whether
-- another page exists. internal ids (wallet, operation, idempotency key) stay hidden.
CREATE FUNCTION wallet_history(u uuid, lim integer, skip integer)
RETURNS TABLE (
    id uuid,
    type transaction_type,
    amount_minutes bigint,
    balance_after bigint,
    created_at timestamptz,
    booking_id uuid,
    contribution_id uuid
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, tv, pg_temp
SET timezone = 'UTC'
AS $$
BEGIN
    PERFORM require(u IS NOT NULL, 'unauthorized');
    PERFORM require(EXISTS (SELECT FROM users AS usr WHERE usr.id = u AND usr.is_active), 'disabled');
    PERFORM require(EXISTS (SELECT FROM wallets AS wal WHERE wal.user_id = u), 'wallet');
    PERFORM require(lim BETWEEN 1 AND 101 AND skip BETWEEN 0 AND 100000, 'paging');

    RETURN QUERY
    SELECT t.id, t.type, t.amount_minutes, t.balance_after, t.created_at,
           t.booking_id, t.contribution_id
    FROM wallet_transactions AS t
    JOIN wallets AS w ON w.id = t.wallet_id
    WHERE w.user_id = u
    ORDER BY t.created_at DESC, t.id DESC
    LIMIT lim OFFSET skip;
END;
$$;

REVOKE ALL ON FUNCTION wallet_balance(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION wallet_history(uuid, integer, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION wallet_balance(uuid) TO tv_runtime;
GRANT EXECUTE ON FUNCTION wallet_history(uuid, integer, integer) TO tv_runtime;
