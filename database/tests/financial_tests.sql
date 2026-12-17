SELECT fails('UPDATE wallets SET balance_minutes=-1','23514');
SELECT fails('SELECT post(fixture(1),120,''INITIAL_CREDIT'',gen_random_uuid())','23505');
SELECT fails('SELECT reserve(2,1,72,105)','insufficient');
SELECT require(NOT EXISTS(SELECT FROM bookings WHERE id=fixture(105)),'rollback');
CREATE FUNCTION reconcile() RETURNS void LANGUAGE sql AS $$
 SELECT require(NOT EXISTS(SELECT FROM wallets w WHERE balance_minutes<>(SELECT coalesce(sum(amount_minutes),0) FROM wallet_transactions WHERE wallet_id=w.id)),'ledger mismatch')
$$;
SELECT reconcile();
