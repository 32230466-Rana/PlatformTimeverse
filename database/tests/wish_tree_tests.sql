DO $$
DECLARE k uuid:=wish(fixture(5),fixture(20),'title','test',100);
BEGIN
 PERFORM fails('SELECT wish(fixture(5),fixture(20),''a'',''b'',100)','23505');
 PERFORM fails(format('SELECT donate(fixture(5),%L,1,fixture(200))',k),'invalid gift');
 PERFORM fails(format('SELECT donate(fixture(6),%L,101,fixture(200))',k),'overfund');
 PERFORM fails(format('SELECT donate(fixture(2),%L,80,fixture(200))',k),'insufficient');
 PERFORM donate(fixture(6),k,10,fixture(200));
 PERFORM donate(fixture(6),k,20,fixture(201));
 PERFORM donate(fixture(7),k,70,fixture(202));
 PERFORM fails(format('SELECT reserve(5,3,40,210,%L)',k),'wish unavailable');
 PERFORM reserve(5,1,40,210,k);
 PERFORM fails(format('SELECT reserve(5,1,42,211,%L)',k),'wish unavailable');
 PERFORM act(fixture(1),fixture(210),'cancel');
 PERFORM reserve(5,1,41,211,k);
 PERFORM act(fixture(5),fixture(211),'cancel');
 PERFORM reserve(5,1,2,212,k);
 PERFORM act(fixture(5),fixture(212),'cancel');
 UPDATE wish_requests SET booking_deadline=now()-interval '1 second' WHERE id=k;
 PERFORM sweep(k); PERFORM sweep(k);
 PERFORM require((SELECT sum(consumed_minutes)=81 AND sum(refunded_minutes)=19 AND sum(consumed_minutes) FILTER(WHERE donor_id=fixture(6))=24 FROM wish_contributions WHERE wish_id=k),'allocation');
 PERFORM require((SELECT balance_minutes=120 FROM wallets WHERE user_id=fixture(5)),'owner');
 PERFORM fails('SELECT wish(fixture(5),fixture(20),''a'',''b'',100)','cooldown');
 PERFORM reconcile();
END $$;
