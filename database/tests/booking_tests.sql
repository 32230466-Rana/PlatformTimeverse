SET search_path=tv,pg_catalog;
CREATE FUNCTION fixture(i int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5(i::text)::uuid $$;
CREATE FUNCTION fails(q text,code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 BEGIN EXECUTE q; EXCEPTION WHEN OTHERS THEN IF SQLSTATE=code OR SQLERRM=code THEN RETURN; END IF; RAISE; END;
 RAISE EXCEPTION 'unexpected success %',q;
END $$;
DO $$
DECLARE i integer; u uuid;
BEGIN
 FOR i IN 1..9 LOOP
 u:=fixture(i);
 INSERT INTO users(id,email,password_hash) VALUES(u,i||'@Test','$argon2id$fixture');
 INSERT INTO wallets(user_id) VALUES(u);
 INSERT INTO account_tokens(user_id,token_hash,purpose,target_email,expires_at) VALUES(u,i::text,'VERIFY_EMAIL',i||'@Test',now()+interval '1 day');
 PERFORM consume(i::text,'VERIFY_EMAIL');
 END LOOP;
 INSERT INTO users(id,email,password_hash,role) VALUES(fixture(10),'admin@test','$argon2id$fixture','ADMIN');
 INSERT INTO categories(id,name) VALUES(fixture(20),'Math'),(fixture(21),'Music');
 FOR i IN 1..3 LOOP
 INSERT INTO services(id,provider_id,category_id,title,description,duration_minutes,cost_minutes) VALUES(fixture(30+i),fixture(i),fixture(CASE WHEN i=3 THEN 21 ELSE 20 END),'lesson','demo',30,81);
 INSERT INTO availability_slots(provider_id,start_at,end_at) VALUES(fixture(i),now(),now()+interval '10 days');
 END LOOP;
END $$;
CREATE FUNCTION reserve(i int,j int,h int,x int,w uuid DEFAULT NULL) RETURNS uuid LANGUAGE sql AS $$
 SELECT book(fixture(i),fixture(30+j),fixture(j),now()+make_interval(hours=>h),fixture(x),w)
$$;
SELECT reserve(2,1,36,100);
SELECT fails('SELECT reserve(3,2,36,101)','overlap');
SELECT fails('SELECT reserve(4,1,300,101)','availability');
SELECT fails('SELECT book(fixture(4),fixture(31),fixture(2),now()+interval ''2 days'',fixture(111))','service');
SELECT fails('SELECT act(fixture(3),fixture(100),''report'',''bad'')','unauthorized');
SELECT fails('UPDATE cancellation_policies SET penalty_percentage=2','P0001');
SELECT act(fixture(2),fixture(100),'cancel');
SELECT require((SELECT refunded_minutes=81 FROM credit_reservations WHERE booking_id=fixture(100)),'grace');
SELECT fails('SELECT act(fixture(2),fixture(100),''cancel'')','cancellation');
SELECT reserve(2,1,8,102);
SELECT act(fixture(2),fixture(102),'cancel');
SELECT require((SELECT provider_credit_minutes=60 FROM credit_reservations WHERE booking_id=fixture(102)),'rounding');
-- Historic fixture for worker recovery without relying on wall-clock sleeps.
CREATE FUNCTION past(i int,age int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO bookings(id,service_id,provider_id,consumer_id,cancellation_policy_version_id,start_at,end_at,cost_minutes,acceptance_deadline,created_at)
 SELECT fixture(i),fixture(31),fixture(1),fixture(4),id,now()-make_interval(hours=>age)-interval '30 minutes',now()-make_interval(hours=>age),10,now()-interval '29 hours',now()-interval '41 hours' FROM cancellation_policy_versions WHERE version=1;
 PERFORM post(fixture(4),-10,'RESERVATION',fixture(i),fixture(i));
 INSERT INTO credit_reservations(booking_id,amount_minutes) VALUES(fixture(i),10);
 UPDATE bookings SET status='CONFIRMED' WHERE id=fixture(i);
END $$;
SELECT past(110,26);
SELECT act(NULL,fixture(110),'tick');
SELECT require((SELECT status='UNDER_REVIEW' FROM bookings WHERE id=fixture(110)),'review');
SELECT act(fixture(10),fixture(110),'resolve','decision',3,false);
SELECT fails('SELECT act(fixture(10),fixture(110),''resolve'',''again'',3)','resolution');
SELECT past(111,1);
SELECT act(fixture(1),fixture(111),'confirm');
SELECT act(fixture(4),fixture(111),'confirm');
SELECT act(fixture(1),fixture(111),'no_report');
SELECT act(fixture(4),fixture(111),'no_report');
SELECT act(NULL,fixture(111),'tick');
SELECT require((SELECT count(*)=1 FROM wallet_transactions WHERE booking_id=fixture(111) AND type='RELEASE'),'duplicate release');
SELECT fails('SELECT review(fixture(1),fixture(111),fixture(5),4,NULL)','ineligible');
UPDATE conversations SET id=fixture(112) WHERE booking_id=fixture(111);
SELECT fails('SELECT * FROM chat(fixture(3),fixture(112))','private');
SELECT past(113,2);
SELECT act(fixture(4),fixture(113),'report','issue');
SELECT require((SELECT status='FROZEN' FROM credit_reservations WHERE booking_id=fixture(113)),'freeze');
