SET search_path=tv,pg_catalog;
CREATE FUNCTION require(ok boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS NOT TRUE THEN RAISE EXCEPTION '%',msg; END IF; END $$;
CREATE FUNCTION gate(u uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM require(current_setting('transaction_isolation')='read committed','isolation');
 PERFORM pg_advisory_xact_lock(261739);
 PERFORM require(u IS NULL OR EXISTS(SELECT FROM users WHERE id=u AND is_active FOR UPDATE),'disabled');
 PERFORM set_config('tv.actor',coalesce(u::text,''),true);
END $$;
CREATE FUNCTION stamp() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at=clock_timestamp(); RETURN NEW; END $$;
CREATE FUNCTION deny() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'immutable %',TG_TABLE_NAME; END $$;
DO $$
DECLARE t text;
BEGIN
 FOR t IN SELECT table_name FROM information_schema.columns WHERE table_schema='tv' AND column_name='updated_at' LOOP
 EXECUTE format('CREATE TRIGGER touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION stamp()',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['wallet_transactions','audit_logs','booking_status_history','categories','dispute_resolutions','cancellation_policies','cancellation_policy_versions'] LOOP
 EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION deny()',t);
 EXECUTE format('CREATE TRIGGER retain BEFORE TRUNCATE ON %I EXECUTE FUNCTION deny()',t);
 END LOOP;
END $$;
CREATE TRIGGER ownership BEFORE UPDATE OF provider_id ON services FOR EACH ROW EXECUTE FUNCTION deny();
CREATE TRIGGER pool BEFORE UPDATE OF user_id,category_id,target_minutes ON wish_requests FOR EACH ROW EXECUTE FUNCTION deny();
CREATE TRIGGER snapshot BEFORE UPDATE OF service_id,provider_id,consumer_id,start_at,end_at,created_at,cost_minutes,wish_id,cancellation_policy_version_id,acceptance_deadline OR DELETE ON bookings FOR EACH ROW EXECUTE FUNCTION deny();
CREATE TRIGGER final BEFORE UPDATE OR DELETE ON credit_reservations FOR EACH ROW WHEN (OLD.settled_at IS NOT NULL) EXECUTE FUNCTION deny();
CREATE TRIGGER fixed BEFORE UPDATE OF amount_minutes,booking_id ON credit_reservations FOR EACH ROW EXECUTE FUNCTION deny();
CREATE FUNCTION seal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF NEW.penalty_percentage NOT BETWEEN 0 AND 100 THEN RAISE check_violation; END IF; PERFORM require(EXISTS(SELECT FROM cancellation_policy_versions WHERE id=NEW.version_id AND xmin=pg_current_xact_id()::text::xid),'sealed'); RETURN NEW; END $$;
CREATE TRIGGER seal BEFORE INSERT ON cancellation_policies FOR EACH ROW EXECUTE FUNCTION seal();
CREATE FUNCTION audit(u uuid,a text,t text,k uuid) RETURNS void LANGUAGE sql AS $$
 INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,outcome) VALUES(u,a,t,k,'SUCCESS')
$$;
CREATE FUNCTION register_user(m text,h text,f text,l text,z text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE u uuid;
BEGIN
 PERFORM gate(NULL);
 PERFORM require((SELECT count(*) FROM users WHERE created_at>clock_timestamp()-interval '1 minute')<coalesce(nullif(current_setting('tv.registration_limit',true),'')::int,120),'registration limit');
 INSERT INTO users(email,password_hash) VALUES(btrim(m),h) RETURNING id INTO u;
 INSERT INTO user_profiles(user_id,first_name,last_name,timezone) VALUES(u,f,l,z);
 INSERT INTO wallets(user_id) VALUES(u);
 PERFORM audit(u,'REGISTER','users',u); RETURN u;
END $$;
CREATE FUNCTION post(u uuid,n bigint,t transaction_type,op uuid,b uuid DEFAULT NULL,c uuid DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE w wallets;
BEGIN
 UPDATE wallets SET balance_minutes=balance_minutes+n WHERE user_id=u AND balance_minutes+n>=0 RETURNING * INTO w;
 PERFORM require(FOUND,'insufficient');
 INSERT INTO wallet_transactions(wallet_id,booking_id,contribution_id,operation_id,idempotency_key,type,amount_minutes,balance_after)
 VALUES(w.id,b,c,op,md5(op::text||t::text||coalesce(c::text,''))::uuid,t,n,w.balance_minutes);
 PERFORM audit(NULL,t::text,'wallets',w.id);
END $$;
CREATE FUNCTION revoke_sessions(u uuid,s uuid DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM gate(u); UPDATE refresh_tokens SET revoked_at=clock_timestamp() WHERE user_id=u AND (s IS NULL OR session_id=s) AND revoked_at IS NULL; PERFORM audit(u,'REVOKE','users',u); END $$;
CREATE FUNCTION rotate(h text,new_hash text,e timestamptz) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE r refresh_tokens;
BEGIN
 PERFORM gate(NULL); SELECT * INTO r FROM refresh_tokens WHERE token_hash=h FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM gate(r.user_id);
 IF r.revoked_at IS NOT NULL OR r.expires_at<=clock_timestamp() THEN PERFORM revoke_sessions(r.user_id,r.session_id); RETURN false; END IF;
 UPDATE refresh_tokens SET revoked_at=clock_timestamp() WHERE id=r.id;
 INSERT INTO refresh_tokens(user_id,session_id,token_hash,expires_at) VALUES(r.user_id,r.session_id,new_hash,e);
 RETURN true;
END $$;
CREATE FUNCTION consume(h text,p token_purpose,replacement text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE a account_tokens; u users;
BEGIN
 PERFORM gate(NULL);
 UPDATE account_tokens SET used_at=clock_timestamp() WHERE token_hash=h AND purpose=p AND used_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp() RETURNING * INTO a;
 PERFORM require(FOUND,'bad token'); PERFORM gate(a.user_id);
 SELECT * INTO STRICT u FROM users WHERE id=a.user_id;
 IF p='RESET_PASSWORD' THEN
 UPDATE users SET password_hash=replacement WHERE id=u.id;
 PERFORM revoke_sessions(u.id);
 UPDATE account_tokens SET revoked_at=clock_timestamp() WHERE user_id=u.id AND purpose=p AND used_at IS NULL AND revoked_at IS NULL;
 ELSE
 PERFORM require(lower(a.target_email)=lower(u.email),'mismatch');
 UPDATE users SET email_verified_at=coalesce(email_verified_at,clock_timestamp()) WHERE id=u.id;
 IF u.role='USER' AND u.email_verified_at IS NULL AND NOT EXISTS(SELECT FROM wallet_transactions x JOIN wallets w ON w.id=x.wallet_id WHERE w.user_id=u.id AND x.type='INITIAL_CREDIT') THEN PERFORM post(u.id,120,'INITIAL_CREDIT',a.id); END IF;
 END IF;
 PERFORM audit(u.id,p::text,'users',u.id);
END $$;
CREATE FUNCTION spent(k uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
 SELECT coalesce(sum(CASE WHEN r.settled_at IS NULL THEN b.cost_minutes ELSE r.provider_credit_minutes END),0) FROM bookings b LEFT JOIN credit_reservations r ON b.id=r.booking_id WHERE b.wish_id=k
$$;
CREATE FUNCTION wish(u uuid,c uuid,t text,d text,n bigint) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE k uuid;
BEGIN
 PERFORM gate(u);
 PERFORM require(NOT EXISTS(SELECT FROM wish_requests WHERE user_id=u AND closed_at+CASE WHEN status='COMPLETED' THEN interval '30 days' ELSE interval '7 days' END>clock_timestamp()),'cooldown');
 INSERT INTO wish_requests(user_id,category_id,title,description,target_minutes,fundraising_deadline) VALUES(u,c,t,d,n,clock_timestamp()+interval '30 days') RETURNING id INTO k; RETURN k;
END $$;
CREATE FUNCTION donate(u uuid,k uuid,n bigint,op uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE w wish_requests; total numeric;
BEGIN
 PERFORM gate(u); SELECT * INTO STRICT w FROM wish_requests WHERE id=k FOR UPDATE;
 PERFORM require(w.user_id<>u AND w.status='FUNDRAISING' AND w.fundraising_deadline>clock_timestamp(),'invalid gift');
 SELECT coalesce(sum(amount_minutes),0)+n INTO total FROM wish_contributions WHERE wish_id=k;
 PERFORM require(total<=w.target_minutes,'overfund');
 INSERT INTO wish_contributions(id,wish_id,donor_id,amount_minutes) VALUES(op,k,u,n);
 PERFORM post(u,-n,'DONATION_SENT',op,NULL,op);
 IF total=w.target_minutes THEN UPDATE wish_requests SET status='FUNDED',funded_at=clock_timestamp(),booking_deadline=clock_timestamp()+interval '7 days' WHERE id=k; END IF;
END $$;
CREATE FUNCTION sweep(k uuid, cancel_actor uuid DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE w wish_requests; s numeric; total numeric; g record; outcome wish_status:='EXPIRED'; op uuid:=gen_random_uuid();
BEGIN
 PERFORM gate(cancel_actor); SELECT * INTO STRICT w FROM wish_requests WHERE id=k FOR UPDATE;
 IF w.closed_at IS NOT NULL THEN RETURN; END IF;
 s:=spent(k); SELECT coalesce(sum(amount_minutes),0) INTO total FROM wish_contributions WHERE wish_id=k;
 IF EXISTS(SELECT FROM bookings b JOIN credit_reservations r ON r.booking_id=b.id WHERE b.wish_id=k AND r.settled_at IS NULL) THEN
 PERFORM require(cancel_actor IS NULL,'open escrow'); RETURN;
 END IF;
 IF cancel_actor IS NOT NULL THEN PERFORM require(cancel_actor=w.user_id AND s=0,'cannot cancel'); outcome:='CANCELLED';
 ELSIF w.status='FUNDRAISING' THEN
 IF w.fundraising_deadline>clock_timestamp() THEN RETURN; END IF;
 IF w.extension_count=0 AND total*2>=w.target_minutes THEN UPDATE wish_requests SET extension_count=1,fundraising_deadline=fundraising_deadline+interval '30 days' WHERE id=k; RETURN; END IF;
 ELSIF s=w.target_minutes THEN outcome:='COMPLETED';
 ELSIF w.booking_deadline>clock_timestamp() THEN RETURN;
 ELSIF s>0 THEN outcome:='COMPLETED';
 END IF;
 PERFORM require(s<=total,'deficit');
 UPDATE wish_requests SET status=outcome,closed_at=clock_timestamp(),completed_at=CASE WHEN outcome='COMPLETED' THEN clock_timestamp() END WHERE id=k;
 FOR g IN WITH donors AS (SELECT donor_id,sum(amount_minutes) a FROM wish_contributions WHERE wish_id=k GROUP BY donor_id),
 ranked AS (SELECT *,div(a*s,total) q,row_number() OVER(ORDER BY mod(a*s,total) DESC,donor_id) rn FROM donors),
 shares AS (SELECT *,q+CASE WHEN rn<=s-sum(q) OVER() THEN 1 ELSE 0 END quota FROM ranked),
 parts AS (SELECT id,donor_id,amount_minutes,quota,div(amount_minutes*quota,a) base,row_number() OVER(PARTITION BY donor_id ORDER BY mod(amount_minutes*quota,a) DESC,id) pos FROM wish_contributions JOIN shares USING(donor_id) WHERE wish_id=k)
 SELECT *,base+CASE WHEN pos<=quota-sum(base) OVER(PARTITION BY donor_id) THEN 1 ELSE 0 END used FROM parts ORDER BY donor_id,id LOOP
 UPDATE wish_contributions SET consumed_minutes=g.used,refunded_minutes=g.amount_minutes-g.used,refunded_at=CASE WHEN g.amount_minutes>g.used THEN clock_timestamp() END WHERE id=g.id;
 IF g.amount_minutes>g.used THEN PERFORM post(g.donor_id,(g.amount_minutes-g.used)::bigint,'DONATION_REFUND',op,NULL,g.id); END IF;
 END LOOP;
 PERFORM audit(cancel_actor,'CLOSE','wish_requests',k);
END $$;
CREATE FUNCTION history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.status=NEW.status THEN RETURN NEW; END IF;
 PERFORM require(CASE OLD.status WHEN 'REQUESTED' THEN NEW.status IN ('CONFIRMED','EXPIRED','REJECTED','CANCELLED')
 WHEN 'CONFIRMED' THEN NEW.status IN ('AWAITING_COMPLETION','CANCELLED')
 WHEN 'AWAITING_COMPLETION' THEN NEW.status IN ('UNDER_REVIEW','DISPUTED','COMPLETED')
 WHEN 'DISPUTED' THEN NEW.status='COMPLETED' WHEN 'UNDER_REVIEW' THEN NEW.status='COMPLETED'
 ELSE TG_OP='INSERT' AND NEW.status='REQUESTED' END,'transition');
 IF NEW.status='CONFIRMED' THEN INSERT INTO conversations(booking_id) VALUES(NEW.id);
 ELSIF NEW.status IN ('COMPLETED','CANCELLED','REJECTED','EXPIRED') THEN UPDATE conversations SET closed_at=clock_timestamp() WHERE booking_id=NEW.id AND closed_at IS NULL; END IF;
 INSERT INTO booking_status_history(booking_id,old_status,new_status,changed_by) VALUES(NEW.id,OLD.status,NEW.status,nullif(current_setting('tv.actor',true),'')::uuid);
 RETURN NEW;
END $$;
CREATE TRIGGER timeline_entry AFTER INSERT OR UPDATE OF status ON bookings FOR EACH ROW EXECUTE FUNCTION history();
CREATE FUNCTION book(u uuid,sid uuid,p uuid,starts timestamptz,k uuid,wid uuid DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE s services; ends timestamptz; made timestamptz; v uuid; w wish_requests;
BEGIN
 PERFORM gate(u); PERFORM id FROM users WHERE id IN(u,p) ORDER BY id FOR UPDATE;
 SELECT * INTO s FROM services WHERE id=sid AND provider_id=p AND is_active FOR SHARE;
 PERFORM require(FOUND AND starts>clock_timestamp() AND EXISTS(SELECT FROM users WHERE id=p AND is_active),'service');
 ends:=starts+make_interval(mins=>s.duration_minutes);
 PERFORM require(EXISTS(SELECT FROM availability_slots WHERE provider_id=p AND start_at<=starts AND end_at>=ends FOR SHARE),'availability');
 PERFORM require(NOT EXISTS(SELECT FROM bookings WHERE (provider_id IN(u,p) OR consumer_id IN(u,p)) AND start_at<ends AND end_at>starts AND status NOT IN ('CANCELLED','REJECTED','EXPIRED')),'overlap');
 SELECT id INTO v FROM cancellation_policy_versions WHERE effective_from<=clock_timestamp() ORDER BY effective_from DESC LIMIT 1;
 IF wid IS NOT NULL THEN
 SELECT * INTO STRICT w FROM wish_requests WHERE id=wid FOR UPDATE;
 PERFORM require(w.user_id=u AND w.category_id=s.category_id AND w.status IN ('FUNDED','IN_USE') AND w.booking_deadline>clock_timestamp() AND spent(wid)+s.cost_minutes<=w.target_minutes,'wish unavailable');
 UPDATE wish_requests SET status='IN_USE' WHERE id=wid;
 END IF;
 made:=clock_timestamp();
 INSERT INTO bookings(id,service_id,provider_id,consumer_id,wish_id,cancellation_policy_version_id,start_at,end_at,cost_minutes,acceptance_deadline,created_at)
 VALUES(k,sid,p,u,wid,v,starts,ends,s.cost_minutes,least(starts,made+interval '12 hours'),made);
 IF wid IS NULL THEN PERFORM post(u,-s.cost_minutes,'RESERVATION',k,k); END IF;
 INSERT INTO credit_reservations(booking_id,amount_minutes) VALUES(k,s.cost_minutes); RETURN k;
END $$;
CREATE FUNCTION settle(b bookings,n bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r bigint:=b.cost_minutes-n; op uuid:=gen_random_uuid();
BEGIN
 UPDATE credit_reservations SET provider_credit_minutes=n,refunded_minutes=r,settled_at=clock_timestamp(),
 status=(CASE WHEN n=0 THEN 'REFUNDED' WHEN r=0 THEN 'RELEASED' ELSE 'SPLIT' END)::reservation_status
 WHERE booking_id=b.id AND amount_minutes=b.cost_minutes AND settled_at IS NULL AND (status='RESERVED' OR EXISTS(SELECT FROM dispute_resolutions WHERE booking_id=b.id AND provider_credit_minutes=n));
 PERFORM require(FOUND,'settled');
 IF n>0 THEN PERFORM post(b.provider_id,n,CASE WHEN b.status='CANCELLED' THEN 'CANCELLATION_COMPENSATION'::transaction_type ELSE 'RELEASE' END,op,b.id); END IF;
 IF b.wish_id IS NULL AND r>0 THEN PERFORM post(b.consumer_id,r,'REFUND',op,b.id); END IF;
 IF b.cancelled_by=b.provider_id THEN UPDATE wish_requests SET booking_deadline=clock_timestamp()+interval '7 days' WHERE id=b.wish_id; END IF;
 PERFORM audit(NULL,'SETTLE','bookings',b.id);
END $$;
CREATE FUNCTION act(u uuid,k uuid,cmd text,d text DEFAULT NULL,n bigint DEFAULT NULL,occurred boolean DEFAULT NULL,reason_code report_reason DEFAULT 'OTHER') RETURNS void LANGUAGE plpgsql AS $$
DECLARE b bookings; ts timestamptz; pro boolean; v cancellation_policy_versions; pay bigint:=0;
BEGIN
 PERFORM gate(u); SELECT * INTO STRICT b FROM bookings WHERE id=k FOR UPDATE;
 ts:=clock_timestamp(); pro:=u=b.provider_id;
 PERFORM require((cmd='tick' AND u IS NULL) OR (cmd='resolve' AND EXISTS(SELECT FROM users WHERE id=u AND role='ADMIN')) OR (cmd NOT IN ('tick','resolve') AND u IN(b.provider_id,b.consumer_id)),'unauthorized');
 IF b.status='CONFIRMED' AND ts>=b.end_at THEN
 PERFORM set_config('tv.actor','',true);
 UPDATE bookings SET status='AWAITING_COMPLETION',report_deadline=end_at+interval '24 hours' WHERE id=k RETURNING * INTO b;
 PERFORM set_config('tv.actor',coalesce(u::text,''),true);
 END IF;
 IF cmd='tick' THEN
 IF b.status='REQUESTED' AND ts>=b.acceptance_deadline THEN UPDATE bookings SET status='EXPIRED' WHERE id=k; PERFORM settle(b,0);
 ELSIF b.status='AWAITING_COMPLETION' AND ts>=b.report_deadline THEN
 IF b.provider_completed_at IS NULL AND b.consumer_completed_at IS NULL THEN UPDATE bookings SET status='UNDER_REVIEW' WHERE id=k; UPDATE credit_reservations SET status='FROZEN' WHERE booking_id=k;
 ELSE UPDATE bookings SET status='COMPLETED',completed_at=ts WHERE id=k; PERFORM settle(b,b.cost_minutes); END IF;
 END IF;
 ELSIF cmd IN ('accept','reject') THEN
 PERFORM require(pro AND b.status='REQUESTED' AND ts<b.acceptance_deadline,'request');
 IF cmd='accept' THEN UPDATE bookings SET status='CONFIRMED' WHERE id=k;
 ELSE UPDATE bookings SET status='REJECTED' WHERE id=k; PERFORM settle(b,0); END IF;
 ELSIF cmd='cancel' THEN
 PERFORM require(b.status IN ('REQUESTED','CONFIRMED') AND ts<b.start_at AND (b.status<>'REQUESTED' OR ts<b.acceptance_deadline),'cancellation');
 SELECT * INTO STRICT v FROM cancellation_policy_versions WHERE id=b.cancellation_policy_version_id;
 IF NOT pro AND NOT(ts<=b.created_at+make_interval(mins=>v.grace_period_minutes) AND b.start_at-ts>=make_interval(hours=>v.grace_min_hours_before)) THEN
 SELECT div(b.cost_minutes::numeric*penalty_percentage,100) INTO STRICT pay FROM cancellation_policies WHERE version_id=v.id AND make_interval(hours=>min_hours_before)<=b.start_at-ts ORDER BY min_hours_before DESC LIMIT 1;
 END IF;
 UPDATE bookings SET status='CANCELLED',cancelled_at=ts,cancelled_by=u WHERE id=k RETURNING * INTO b; PERFORM settle(b,pay);
 ELSIF cmd='resolve' THEN
 PERFORM require(b.status IN ('DISPUTED','UNDER_REVIEW') AND n BETWEEN 0 AND b.cost_minutes,'resolution');
 INSERT INTO dispute_resolutions(booking_id,resolved_by,provider_credit_minutes,consumer_refund_minutes,resolution_notes,service_occurred) VALUES(k,u,n,b.cost_minutes-n,d,occurred);
 UPDATE reports SET status='RESOLVED',resolved_at=ts WHERE booking_id=k;
 UPDATE report_attachments SET delete_after=ts+interval '30 days' WHERE report_id IN(SELECT id FROM reports WHERE booking_id=k);
 UPDATE bookings SET status='COMPLETED',completed_at=ts WHERE id=k; PERFORM settle(b,n); PERFORM audit(u,'RESOLVE','bookings',k);
 ELSE
 PERFORM require(ts<b.report_deadline AND (b.status='AWAITING_COMPLETION' OR (cmd='report' AND b.status='DISPUTED')),'window');
 IF cmd='report' THEN
 INSERT INTO reports(booking_id,reporter_id,reason,description) VALUES(k,u,reason_code,d);
 UPDATE bookings SET status='DISPUTED' WHERE id=k;
 UPDATE credit_reservations SET status='FROZEN' WHERE booking_id=k AND settled_at IS NULL;
 PERFORM require(FOUND,'no hold');
 ELSIF cmd='confirm' THEN
 PERFORM require((CASE WHEN pro THEN b.provider_completed_at ELSE b.consumer_completed_at END) IS NULL,'confirmed');
 UPDATE bookings SET provider_completed_at=CASE WHEN pro THEN ts ELSE provider_completed_at END,consumer_completed_at=CASE WHEN NOT pro THEN ts ELSE consumer_completed_at END,report_deadline=CASE WHEN coalesce(provider_completed_at,consumer_completed_at) IS NOT NULL THEN ts+interval '10 minutes' ELSE report_deadline END WHERE id=k;
 ELSE
 PERFORM require(cmd='no_report' AND b.provider_completed_at IS NOT NULL AND b.consumer_completed_at IS NOT NULL,'confirm first');
 UPDATE bookings SET provider_no_report_at=CASE WHEN pro THEN ts ELSE provider_no_report_at END,consumer_no_report_at=CASE WHEN NOT pro THEN ts ELSE consumer_no_report_at END WHERE id=k RETURNING * INTO b;
 IF b.provider_no_report_at IS NOT NULL AND b.consumer_no_report_at IS NOT NULL THEN UPDATE bookings SET status='COMPLETED',completed_at=ts WHERE id=k; PERFORM settle(b,b.cost_minutes); END IF;
 END IF;
 END IF;
END $$;
CREATE FUNCTION review(u uuid,k uuid,other uuid,stars integer,body text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM gate(u);
 PERFORM require(EXISTS(SELECT FROM bookings WHERE id=k AND status='COMPLETED' AND u IN(provider_id,consumer_id) AND other IN(provider_id,consumer_id) AND coalesce((SELECT service_occurred FROM dispute_resolutions WHERE booking_id=k),coalesce(provider_completed_at,consumer_completed_at) IS NOT NULL)),'ineligible');
 INSERT INTO reviews(booking_id,reviewer_id,reviewee_id,rating,comment) VALUES(k,u,other,stars,body);
END $$;
CREATE FUNCTION chat(u uuid,c uuid,body text DEFAULT NULL,before_time timestamptz DEFAULT 'infinity',before_id uuid DEFAULT NULL) RETURNS SETOF messages LANGUAGE plpgsql AS $$
DECLARE b bookings; closed timestamptz;
BEGIN PERFORM gate(u);
 SELECT x.* INTO STRICT b FROM conversations y JOIN bookings x ON x.id=y.booking_id WHERE y.id=c FOR UPDATE;
 SELECT closed_at INTO closed FROM conversations WHERE id=c;
 IF u IN(b.provider_id,b.consumer_id) THEN
 IF body IS NOT NULL THEN PERFORM require(closed IS NULL,'closed'); INSERT INTO messages(conversation_id,sender_id,content) VALUES(c,u,body); END IF;
 ELSE PERFORM require(body IS NULL AND b.status='DISPUTED' AND EXISTS(SELECT FROM users WHERE id=u AND role='ADMIN'),'private'); PERFORM audit(u,'INVESTIGATE','conversations',c); END IF;
 RETURN QUERY SELECT * FROM messages WHERE conversation_id=c AND (created_at,id)<(before_time,before_id) ORDER BY created_at DESC,id DESC LIMIT 50;
END $$;
CREATE FUNCTION inbox_for(u uuid) RETURNS SETOF notifications LANGUAGE plpgsql AS $$
BEGIN PERFORM gate(u); RETURN QUERY SELECT * FROM notifications WHERE user_id=u ORDER BY created_at DESC; END $$;
CREATE FUNCTION evidence_key(u uuid,k uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE result text;
BEGIN PERFORM gate(u);
 SELECT a.storage_key INTO STRICT result FROM report_attachments a JOIN reports r ON r.id=a.report_id WHERE a.id=k AND a.deleted_at IS NULL AND (a.delete_after IS NULL OR a.delete_after>clock_timestamp()) AND (r.reporter_id=u OR (r.status IN ('OPEN','UNDER_REVIEW') AND EXISTS(SELECT FROM users WHERE id=u AND role='ADMIN')));
 PERFORM audit(u,'EVIDENCE_READ','report_attachments',k); RETURN result;
END $$;
CREATE FUNCTION category_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.category_id IS DISTINCT FROM OLD.category_id THEN
 PERFORM require(NOT EXISTS(SELECT FROM bookings WHERE service_id=OLD.id AND status NOT IN ('EXPIRED','REJECTED','CANCELLED','COMPLETED')),'active listing');
 INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,old_values,new_values,outcome)
 VALUES(nullif(current_setting('tv.actor',true),'')::uuid,'RECLASSIFY','services',OLD.id,jsonb_build_object('category',OLD.category_id),jsonb_build_object('category',NEW.category_id),'SUCCESS');
 END IF; RETURN NEW;
END $$;
CREATE TRIGGER category_lock BEFORE UPDATE OF category_id ON services FOR EACH ROW EXECUTE FUNCTION category_guard();
CREATE FUNCTION reclassify(u uuid,k uuid,c uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM gate(u); UPDATE services SET category_id=c WHERE id=k AND provider_id=u; PERFORM require(FOUND,'owner'); END $$;
CREATE FUNCTION disable_user(admin_id uuid,k uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM gate(admin_id); PERFORM require(EXISTS(SELECT FROM users WHERE id=admin_id AND role='ADMIN'),'admin');
 UPDATE users SET is_active=false WHERE id=k; PERFORM require(FOUND,'unknown');
 UPDATE refresh_tokens SET revoked_at=clock_timestamp() WHERE user_id=k AND revoked_at IS NULL;
 UPDATE account_tokens SET revoked_at=clock_timestamp() WHERE user_id=k AND revoked_at IS NULL AND used_at IS NULL;
 PERFORM audit(admin_id,'DISABLE','users',k);
END $$;
CREATE FUNCTION category_activity(u uuid,since_at timestamptz) RETURNS SETOF audit_logs LANGUAGE plpgsql AS $$
BEGIN PERFORM gate(u); PERFORM require(EXISTS(SELECT FROM users WHERE id=u AND role='ADMIN'),'admin');
 PERFORM audit(u,'CATEGORY_INVESTIGATION','services',NULL);
 RETURN QUERY SELECT * FROM audit_logs WHERE action='RECLASSIFY' AND created_at>=since_at ORDER BY created_at DESC;
END $$;
CREATE FUNCTION evidence_open() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM require(EXISTS(SELECT FROM reports WHERE id=NEW.report_id AND resolved_at IS NULL FOR UPDATE),'closed report');
 NEW.delete_after:=NULL; NEW.deleted_at:=NULL; RETURN NEW;
END $$;
CREATE TRIGGER open_only BEFORE INSERT ON report_attachments FOR EACH ROW EXECUTE FUNCTION evidence_open();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA tv FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA tv FROM PUBLIC;
DO $$
DECLARE f regprocedure;
BEGIN
 FOR f IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace='tv'::regnamespace LOOP
 EXECUTE format('ALTER FUNCTION %s SET search_path=pg_catalog,tv,pg_temp',f);
 EXECUTE format('ALTER FUNCTION %s SET timezone=%L',f,'UTC');
 EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER',f);
 END LOOP;
END $$;

