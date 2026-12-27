// Run with node --test tests/disputes.integration.mjs from backend (Docker required).
// TV_TEST_MIGRATIONS accepts current, origin/develop or origin/feature/totp-two-factor-auth.
// Always start a disposable cluster. Never read the application connection URL.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { DisputeService } from '../disputes/disputeService.ts';

const database = new URL('../../database/', import.meta.url);
const sql = path => readFile(new URL(path, database), 'utf8');
const password = () => randomBytes(24).toString('hex');

async function applyMigrations(owner, t) {
  const source = process.env.TV_TEST_MIGRATIONS ?? 'current';
  let files;
  let readMigration;
  if (source === 'current') {
    files = await readdir(new URL('migrations/', database));
    readMigration = file => sql('migrations/' + file);
  } else {
    assert.ok(['origin/develop', 'origin/feature/totp-two-factor-auth'].includes(source));
    const git = (...args) => execFileSync('git', args, { cwd: new URL('../', database), encoding: 'utf8' });
    const commit = git('rev-parse', '--verify', source).trim();
    const directory = commit + ':database/migrations';
    files = git('ls-tree', '--name-only', directory).trim().split(/\r?\n/);
    readMigration = file => git('show', directory + '/' + file);
  }

  const migrations = files.filter(file => file.endsWith('.sql')).sort();
  assert.ok(migrations.length > 0);
  for (const file of migrations) {
    await owner.query(await readMigration(file));
  }
  t.diagnostic(source + ': ' + migrations.length + ' migrations');
}

async function executableFunctions(runtime) {
  const { rows } = await runtime.query(`
    SELECT oid::regprocedure::text AS signature, prosecdef, proconfig
    FROM pg_proc
    WHERE pronamespace = 'tv'::regnamespace AND has_function_privilege(oid, 'EXECUTE')`);
  return rows;
}

async function isolatedDatabase(t) {
  const secret = password();
  const docker = (...args) => execFileSync('docker', args, {
    encoding: 'utf8', env: { ...process.env, POSTGRES_PASSWORD: secret },
  }).trim();
  const container = docker('run', '--rm', '-d', '--tmpfs', '/var/lib/postgresql/data',
    '-e', 'POSTGRES_PASSWORD', '-p', '127.0.0.1::5432', 'postgres:17');
  const pools = [];
  t.after(async () => {
    try {
      await Promise.all(pools.map(pool => pool.end()));
    } finally {
      docker('stop', '-t', '2', container);
    }
  });
  const port = Number(docker('port', container, '5432/tcp').split(':').at(-1));
  assert.ok(Number.isInteger(port) && port > 0);
  const config = { host: '127.0.0.1', port, database: 'postgres', ssl: false, connectionTimeoutMillis: 2000 };
  const bootstrap = new pg.Pool({ ...config, user: 'postgres', password: secret, max: 1 });
  pools.push(bootstrap);
  for (let attempt = 0; ; attempt++) {
    try {
      await bootstrap.query('SELECT 1');
      break;
    } catch (error) {
      if (attempt >= 60) throw error;
      await delay(250);
    }
  }
  // Develop's migrations expect the real owner role (031 sets default privileges for it), as in docker-compose.
  await bootstrap.query("CREATE ROLE tv_owner LOGIN SUPERUSER PASSWORD '" + secret + "'");
  const owner = new pg.Pool({ ...config, user: 'tv_owner', password: secret, max: 3 });
  pools.push(owner);
  // Develop's auth migrations grant execution to this role during setup.
  const runtimeSecret = password();
  await owner.query("CREATE ROLE tv_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '" + runtimeSecret + "'");
  await applyMigrations(owner, t);
  await owner.query('GRANT USAGE ON SCHEMA tv TO tv_runtime');
  await owner.query('ALTER ROLE tv_runtime IN DATABASE postgres SET search_path=pg_catalog,tv');

  const runtime = new pg.Pool({ ...config, user: 'tv_runtime', password: runtimeSecret });
  pools.push(runtime);
  const baseline = await executableFunctions(runtime);
  await owner.query(await sql('drafts/disputes.sql'));
  return { owner, runtime, baseline };
}

async function fixtures(owner) {
  const [provider, consumer, outsider, admin, disabled] = Array.from({ length: 5 }, () => randomUUID());
  await owner.query(`
    INSERT INTO tv.users(id, email, password_hash, role, is_active)
    SELECT id, id || '@test.invalid', '$argon2id$fixture',
           CASE WHEN id = $2 THEN 'ADMIN' ELSE 'USER' END::tv.user_role, id <> $3
    FROM unnest($1::uuid[]) AS id`, [[provider, consumer, outsider, admin, disabled], admin, disabled]);
  const serviceId = randomUUID();
  await owner.query(`
    WITH category AS (INSERT INTO tv.categories(name) VALUES ('Lesson') RETURNING id)
    INSERT INTO tv.services(id, provider_id, category_id, title, description, duration_minutes, cost_minutes)
    SELECT $1, $2, id, 'Lesson', 'Test', 30, 60 FROM category`, [serviceId, provider]);
  const wish = randomUUID();
  await owner.query(`
    INSERT INTO tv.wish_requests(id,user_id,category_id,title,description,target_minutes,status,fundraising_deadline)
    SELECT $1,$2,category_id,'Lesson','Test',60,'IN_USE',now() FROM tv.services WHERE id=$3`,
    [wish, consumer, serviceId]);
  const ids = Array.from({ length: 4 }, () => randomUUID());
  const [main, funded, automatic, expired] = ids;
  await owner.query(`
    INSERT INTO tv.bookings(id,service_id,provider_id,consumer_id,wish_id,cancellation_policy_version_id,
                            start_at,end_at,cost_minutes,created_at,acceptance_deadline)
    SELECT k,$2,$3,$4,CASE WHEN n=2 THEN $5::uuid END,p.id,
           now()-n*interval '1 hour',now()-n*interval '1 hour'+interval '30 minutes',
           60,now()-interval '2 days',now()-interval '36 hours'
    FROM unnest($1::uuid[]) WITH ORDINALITY AS f(k,n)
    CROSS JOIN tv.cancellation_policy_versions p WHERE p.version=1`, [ids,serviceId,provider,consumer,wish]);
  await owner.query(`
    INSERT INTO tv.credit_reservations(booking_id,amount_minutes) SELECT id,60 FROM tv.bookings;
    UPDATE tv.bookings SET status='CONFIRMED';
    UPDATE tv.bookings SET status='AWAITING_COMPLETION',report_deadline=end_at+interval '24 hours';
  `);
  await owner.query("UPDATE tv.bookings SET report_deadline=now() WHERE id IN ($1,$2)", [automatic, expired]);
  await owner.query("SELECT tv.act(NULL,$1,'tick')", [automatic]);
  await owner.query("INSERT INTO tv.wallets(user_id) VALUES ($1),($2)", [provider, consumer]);
  return { provider, consumer, outsider, admin, disabled, main, funded, automatic, expired, wish };
}

test('Disputes draft on PostgreSQL 17', async t => {
  const { owner, runtime, baseline } = await isolatedDatabase(t);
  const service = new DisputeService(runtime);
  const { provider, consumer, outsider, admin, disabled, main, funded, automatic, expired, wish } = await fixtures(owner);
  const one = async (sql, ...args) => (await owner.query(sql, args)).rows[0];
  const missing = { code: 'P0002' };
  const denied = message => ({ code: 'P0001', message });
  const submit = (actor, booking) => service.submitReport(actor, booking, { reason: 'OTHER', description: ' private complaint ' });
  const decide = (actor, booking, amount = '25') => service.resolveDispute(actor, booking, {
    providerCreditMinutes: amount, serviceOccurred: false, resolutionNotes: ' internal finding ',
  });

  await t.test('only seven additional grants, no table or financial access', async () => {
    const after = await executableFunctions(runtime);
    const added = after.filter(row => !baseline.some(old => old.signature === row.signature));
    assert.equal(after.length, baseline.length + 7);
    assert.deepEqual(added.map(row => row.signature).sort(), [
      'dispute_details(uuid,uuid)', 'dispute_queue(uuid,booking_status,integer,text)',
      'report_details(uuid,uuid)', 'reports_for(uuid,report_status,integer,text)',
      'resolution_for(uuid,uuid)', 'resolve_dispute(uuid,uuid,bigint,boolean,text)',
      'submit_report(uuid,uuid,report_reason,text)',
    ]);
    for (const row of added) {
      assert.ok(row.prosecdef && row.proconfig.includes('search_path=pg_catalog, tv, pg_temp'));
    }
    t.diagnostic(baseline.length + ' baseline grants, ' + after.length + ' after draft');
    assert.equal((await runtime.query(`
      SELECT FROM pg_class WHERE relnamespace='tv'::regnamespace AND relkind IN ('r','p')
      AND (has_table_privilege(oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(oid,'SELECT,INSERT,UPDATE,REFERENCES'))`)).rowCount, 0);
    assert.equal((await owner.query(`
      SELECT FROM pg_proc, LATERAL aclexplode(coalesce(proacl,acldefault('f',proowner))) acl
      WHERE pronamespace='tv'::regnamespace AND acl.grantee=0`)).rowCount, 0);
    for (const call of ["act(NULL,NULL,'tick')", 'settle(NULL,0)', 'dispute_text(NULL)']) {
      await assert.rejects(runtime.query('SELECT tv.' + call), { code: '42501' });
    }
  });

  await t.test('all seven reject missing, disabled and null identities', async () => {
    await owner.query("UPDATE tv.users SET role='ADMIN' WHERE id=$1", [disabled]);
    for (const actor of [disabled, randomUUID(), null]) {
      for (const call of ["submit_report($1,NULL,'OTHER','x')", 'reports_for($1,NULL,1,NULL)',
        'report_details($1,NULL)', 'dispute_queue($1,NULL,1,NULL)', 'dispute_details($1,NULL)',
        "resolve_dispute($1,NULL,0,false,'x')", 'resolution_for($1,NULL)']) {
        await assert.rejects(runtime.query('SELECT tv.' + call, [actor]), denied('disabled'));
      }
    }
  });

  await t.test('participant reporting, window, UTF-16 and duplicate protection', async () => {
    await assert.rejects(submit(outsider, main), missing);
    await assert.rejects(submit(provider, expired), denied('window'));
    const raw = body => runtime.query("SELECT tv.submit_report($1,$2,'OTHER',$3) AS r", [provider, funded, body]);
    const text = '😀'.repeat(2500);
    for (const body of [null, '\uFEFF ', text + 'x']) {
      await assert.rejects(raw(body), { code: '22023' });
    }
    assert.equal((await raw('\uFEFF' + text + ' ')).rows[0].r.description, text);
    const r = await submit(provider, main);
    assert.equal(r.description, 'private complaint');
    await assert.rejects(submit(provider, main), { code: '23505', constraint: 'reports_booking_id_reporter_id_key' });
    await submit(consumer, main);
    assert.deepEqual(await service.getReportDetails(provider, r.id), r);
    assert.deepEqual(await service.getReportDetails(admin, r.id), r);
    await assert.rejects(service.getReportDetails(consumer, r.id), missing);
    await assert.rejects(service.getReportDetails(outsider, r.id), missing);
    assert.equal((await one('SELECT status FROM tv.credit_reservations WHERE booking_id=$1', main)).status, 'FROZEN');
    await owner.query(`INSERT INTO tv.report_attachments(report_id,storage_key,file_name,mime_type,file_size)
      VALUES ($1,'key','test.png','image/png',20)`, [r.id]);
  });

  await t.test('scope and filter before paging, including ties and automatic reviews', async () => {
    const queue = query => service.getDisputeQueue(admin, query);
    const first = await queue({ limit: 2 });
    const last = await queue({ limit: 2, cursor: first.nextCursor });
    assert.equal(last.nextCursor, null);
    assert.deepEqual([...first.disputes, ...last.disputes].map(d => d.bookingId), [main,funded,automatic].sort().reverse());
    assert.equal((await queue({ limit: 1, status: 'UNDER_REVIEW' })).disputes[0].bookingId, automatic);
    assert.deepEqual((await service.getDisputeDetails(admin, automatic)).reports, []);
    assert.equal((await service.getDisputeDetails(admin, main)).reports.length, 2);
    const page = await service.getMyReports(provider, { limit: 1, status: 'OPEN' });
    const end = await service.getMyReports(provider, { limit: 1, cursor: page.nextCursor });
    assert.deepEqual([page.reports[0].bookingId, end.reports[0].bookingId], [main, funded]);
    assert.equal(end.nextCursor, null);
    assert.deepEqual(await service.getMyReports(outsider, { limit: 1 }), { reports: [], nextCursor: null });
    for (const fn of ['reports_for', 'dispute_queue']) {
      const run = (limit, cursor) => runtime.query('SELECT tv.' + fn + '($1,NULL,$2,$3)', [admin,limit,cursor]);
      await assert.rejects(run(51, null), { code: '22023' });
      await assert.rejects(run(1, 'bad'), denied('invalid cursor'));
    }
  });

  await t.test('current role and independence, retaining ordinary participant access', async () => {
    await assert.rejects(service.getDisputeQueue(consumer, { limit: 5 }), denied('admin'));
    await assert.rejects(service.getDisputeDetails(consumer, main), denied('admin'));
    await assert.rejects(decide(consumer, main), denied('admin'));
    await owner.query("UPDATE tv.users SET role='ADMIN' WHERE id=$1", [consumer]);
    assert.deepEqual((await service.getDisputeQueue(consumer, { limit: 5 })).disputes, []);
    await assert.rejects(service.getDisputeDetails(consumer, main), missing);
    await assert.rejects(decide(consumer, main), denied('unauthorized'));
    const other = (await service.getMyReports(provider, { limit: 1 })).reports[0];
    await assert.rejects(service.getReportDetails(consumer, other.id), missing);
    assert.equal((await service.getMyReports(consumer, { limit: 1 })).reports.length, 1);
  });

  await t.test('invalid allocations and missing holds cannot close a case', async () => {
    await assert.rejects(decide(admin, main, '61'), denied('resolution'));
    await owner.query("UPDATE tv.credit_reservations SET status='RESERVED' WHERE booking_id=$1", [main]);
    await assert.rejects(decide(admin, main), denied('no hold'));
    await owner.query("UPDATE tv.credit_reservations SET status='FROZEN' WHERE booking_id=$1", [main]);
    await assert.rejects(service.getResolution(admin, main), missing);
  });

  await t.test('one immutable decision settles once, schedules evidence and hides notes', async () => {
    const results = await Promise.allSettled([decide(admin, main), decide(admin, main)]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(results.find(r => r.status === 'rejected').reason.message, 'resolution');
    const { resolutionNotes, resolvedBy, ...summary } = results.find(r => r.status === 'fulfilled').value;
    assert.equal(resolutionNotes, 'internal finding');
    assert.equal(resolvedBy, admin);
    assert.equal(summary.consumerRefundMinutes, '35');
    assert.equal(summary.serviceOccurred, false);
    for (const actor of [admin, provider, consumer]) {
      assert.deepEqual(await service.getResolution(actor, main), summary);
    }
    await assert.rejects(service.getResolution(outsider, main), missing);
    await assert.rejects(service.getDisputeDetails(admin, main), missing);
    for (const command of ['UPDATE tv.dispute_resolutions SET service_occurred=true', 'DELETE FROM tv.dispute_resolutions']) {
      await assert.rejects(owner.query(command), denied('immutable dispute_resolutions'));
    }
    const reports = await service.getMyReports(provider, { limit: 10, status: 'RESOLVED' });
    assert.equal(reports.reports[0].bookingId, main);
    assert.ok((await one(`SELECT a.delete_after=r.resolved_at+interval '30 days' AS scheduled
      FROM tv.report_attachments a JOIN tv.reports r ON r.id=a.report_id`)).scheduled);
    assert.deepEqual((await owner.query(`SELECT w.user_id, t.amount_minutes FROM tv.wallet_transactions t
      JOIN tv.wallets w ON w.id=t.wallet_id WHERE t.booking_id=$1 ORDER BY t.amount_minutes`, [main])).rows,
      [{ user_id: provider, amount_minutes: '25' }, { user_id: consumer, amount_minutes: '35' }]);
  });

  await t.test('wish refund remains in wish accounting, automatic case allows full refund', async () => {
    await owner.query('SET search_path=pg_catalog,tv');
    assert.equal((await one('SELECT tv.spent($1) AS spent', wish)).spent, '60');
    await decide(admin, funded);
    assert.equal((await one('SELECT tv.spent($1) AS spent', wish)).spent, '25');
    assert.deepEqual((await owner.query('SELECT type FROM tv.wallet_transactions WHERE booking_id=$1', [funded])).rows,
      [{ type: 'RELEASE' }]);
    assert.equal((await decide(admin, automatic, '0')).consumerRefundMinutes, '60');
    assert.deepEqual(await service.getDisputeQueue(admin, { limit: 10 }), { disputes: [], nextCursor: null });
  });

  await t.test('audit records identify successful access without storing sensitive text', async () => {
    const logs = (await owner.query('SELECT * FROM tv.audit_logs WHERE actor_user_id=$1', [admin])).rows;
    assert.equal(logs.filter(r => r.action === 'RESOLVE' && r.entity_id === main).length, 1);
    for (const action of ['INVESTIGATE', 'DISPUTE_QUEUE', 'RESOLUTION_READ']) {
      assert.ok(logs.some(r => r.action === action));
    }
    assert.doesNotMatch(JSON.stringify(logs), /private complaint|internal finding/);
  });
});
