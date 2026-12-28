// Run with node --test tests/reviews.integration.mjs from backend (Docker required).
// Set TV_TEST_MIGRATIONS=origin/develop to read that Git snapshot without a checkout.
// Always start a disposable cluster. Never read the application connection URL.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { ReviewService } from '../reviews/reviewService.ts';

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
    assert.equal(source, 'origin/develop');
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
  const owner = new pg.Pool({ ...config, user: 'tv_owner', password: secret, max: 1 });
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
  await owner.query(await sql('drafts/reviews.sql'));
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
  const bookings = Array.from({ length: 55 }, () => randomUUID());
  await owner.query(`
    INSERT INTO tv.bookings(id, service_id, provider_id, consumer_id, cancellation_policy_version_id,
                           start_at, end_at, cost_minutes, created_at, acceptance_deadline)
    SELECT b.id, $2, $3, $4, policy.id, now() - n * interval '1 day',
           now() - n * interval '1 day' + interval '30 min', 60,
           now() - (n+1) * interval '1 day', now() - (n+1) * interval '1 day' + interval '12 hours'
    FROM unnest($1::uuid[]) WITH ORDINALITY AS b(id,n)
    CROSS JOIN tv.cancellation_policy_versions policy WHERE policy.version = 1`,
    [bookings, serviceId, provider, consumer]);
  const [pending, denied, approved] = bookings;
  await owner.query("UPDATE tv.bookings SET status='CONFIRMED' WHERE id <> $1", [pending]);
  await owner.query("UPDATE tv.bookings SET status='AWAITING_COMPLETION' WHERE status='CONFIRMED'");
  await owner.query("UPDATE tv.bookings SET status='DISPUTED' WHERE id IN ($1,$2)", [denied, approved]);
  await owner.query(`
    INSERT INTO tv.dispute_resolutions(booking_id,resolved_by,provider_credit_minutes,
                                       consumer_refund_minutes,resolution_notes,service_occurred)
    VALUES ($1,$3,60,0,'No service',false), ($2,$3,0,60,'Service occurred',true)`,
    [denied, approved, admin]);
  await owner.query(`
    UPDATE tv.bookings SET status='COMPLETED', completed_at=now(),
      provider_completed_at=CASE WHEN status='AWAITING_COMPLETION' THEN end_at END
    WHERE status IN ('AWAITING_COMPLETION','DISPUTED')`);
  return { provider, consumer, outsider, admin, disabled, pending, denied, approved, bookings };
}

test('Reviews draft on PostgreSQL 17', async t => {
  const { owner, runtime, baseline } = await isolatedDatabase(t);
  const service = new ReviewService(runtime);
  const { provider, consumer, outsider, admin, disabled, pending, denied, approved, bookings } =
    await fixtures(owner);
  const completed = bookings[3];
  const page = { limit: 10 };
  const businessError = message => ({ code: 'P0001', message });

  await t.test('the draft adds only its four wrappers and keeps private access blocked', async () => {
    const before = baseline.map(row => row.signature);
    const wrappers = [
      'review_summary(uuid,uuid)',
      'reviews_by_user(uuid,integer,text)',
      'reviews_for_user(uuid,uuid,integer,text)',
      'submit_review(uuid,uuid,integer,text)',
    ];
    const after = await executableFunctions(runtime);
    assert.deepEqual(after.map(row => row.signature).sort(), [...before, ...wrappers].sort());
    t.diagnostic(before.length + ' baseline grants, ' + after.length + ' after draft');

    for (const row of after) {
      if (!wrappers.includes(row.signature)) continue;
      assert.ok(row.prosecdef);
      assert.ok(row.proconfig.includes('search_path=pg_catalog, tv, pg_temp'));
    }

    const tableAccess = await runtime.query(`
      SELECT relname FROM pg_class
      WHERE relnamespace = 'tv'::regnamespace AND relkind IN ('r', 'p')
        AND (has_table_privilege(oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege(oid, 'SELECT, INSERT, UPDATE, REFERENCES'))`);
    assert.deepEqual(tableAccess.rows, []);
    await assert.rejects(runtime.query('SELECT tv.require(true,NULL)'), { code: '42501' });
    await assert.rejects(runtime.query('SELECT tv.gate(NULL)'), { code: '42501' });
    await assert.rejects(runtime.query('SELECT * FROM tv.reviews'), { code: '42501' });
    await assert.rejects(runtime.query('SELECT tv.review(NULL,NULL,NULL,5,NULL)'), { code: '42501' });
    const publicGrants = await owner.query(`
      SELECT proname FROM pg_proc, LATERAL aclexplode(coalesce(proacl, acldefault('f',proowner))) acl
      WHERE pronamespace='tv'::regnamespace AND acl.grantee=0`);
    assert.equal(publicGrants.rowCount, 0);
  });

  await t.test('empty pages, empty summary and account checks', async () => {
    assert.deepEqual(await service.getReviewSummary(provider, provider), { averageRating: null, reviewCount: 0 });
    assert.deepEqual(await service.getSubmittedReviews(provider, page), { reviews: [], nextCursor: null });
    await assert.rejects(service.getReceivedReviews(admin, provider, page), businessError('unauthorized'));
    await assert.rejects(service.getReviewSummary(outsider, provider), businessError('unauthorized'));
    await assert.rejects(service.getSubmittedReviews(disabled, page), businessError('disabled'));
    await assert.rejects(runtime.query('SELECT tv.review_summary(NULL,NULL)'), businessError('unauthorized'));
  });

  await t.test('existing eligibility rules, both participants and duplicate protection', async () => {
    for (const [actor, booking] of [[provider, pending], [provider, denied], [outsider, completed]]) {
      await assert.rejects(service.submitReview(actor, booking, { rating: 5 }), businessError('ineligible'));
    }
    await assert.rejects(service.submitReview(disabled, completed, { rating: 5 }), businessError('disabled'));
    const first = await service.submitReview(provider, approved, { rating: 5 });
    assert.equal(first.revieweeId, consumer);
    assert.equal(first.comment, null);
    const second = await service.submitReview(consumer, approved, { rating: 3, comment: "It's good" });
    assert.equal(second.revieweeId, provider);
    assert.equal(second.comment, "It's good");
    await assert.rejects(service.submitReview(provider, approved, { rating: 1 }),
      { code: '23505', constraint: 'reviews_booking_id_reviewer_id_key' });
    assert.deepEqual((await service.getReceivedReviews(provider, provider, page)).reviews, [second]);
    assert.deepEqual((await service.getSubmittedReviews(provider, page)).reviews, [first]);
  });

  await t.test('rating and UTF-16 limits, concurrent submissions return only one winner', async () => {
    const comment = String.fromCodePoint(0x1f600).repeat(1000);
    await assert.rejects(service.submitReview(provider, completed, { rating: 6 }), businessError('invalid rating'));
    await assert.rejects(service.submitReview(provider, completed, { rating: 1, comment: comment + 'x' }),
      businessError('invalid comment'));
    const results = await Promise.allSettled([1, 2].map(() =>
      service.submitReview(provider, completed, { rating: 2, comment })));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.find(result => result.status === 'rejected').reason.code, '23505');
    assert.deepEqual(await service.getReviewSummary(consumer, consumer), { averageRating: 3.5, reviewCount: 2 });
  });

  await t.test('both lists preserve microseconds, ties and maximum page lookahead', async () => {
    await owner.query(`
      INSERT INTO tv.reviews(booking_id, reviewer_id, reviewee_id, rating)
      SELECT id, $2, $3, 4 FROM unnest($1::uuid[]) AS id`, [bookings.slice(4), provider, consumer]);
    await owner.query(`
      UPDATE tv.reviews SET created_at = CASE WHEN booking_id=$1 THEN '2026-01-01 00:00:00.123457Z'
        ELSE '2026-01-01 00:00:00.123456Z' END::timestamptz WHERE reviewer_id=$2`, [completed, provider]);
    const expected = await owner.query(`
      SELECT id FROM tv.reviews WHERE reviewer_id=$1 ORDER BY created_at DESC,id DESC`, [provider]);
    for (const list of [
      query => service.getSubmittedReviews(provider, query),
      query => service.getReceivedReviews(consumer, consumer, query),
    ]) {
      const first = await list({ limit: 50 });
      assert.equal(first.reviews.length, 50);
      assert.equal(first.reviews[0].createdAt, '2026-01-01T00:00:00.123457Z');
      assert.match(first.nextCursor, /\.123456Z~/);
      const last = await list({ limit: 3, cursor: first.nextCursor });
      assert.equal(last.nextCursor, null);
      assert.deepEqual([...first.reviews, ...last.reviews].map(row => row.id), expected.rows.map(row => row.id));
      for (const cursor of ['bad', first.nextCursor.replace('01-01', '02-30'), first.nextCursor.slice(0, -1) + 'x',
        first.nextCursor.slice(0, 28) + '11111111-1111-0111-1111-111111111111']) {
        await assert.rejects(list({ limit: 1, cursor }), businessError('invalid cursor'));
      }
      for (const limit of [0, 51, null]) await assert.rejects(list({ limit }), businessError('invalid limit'));
    }
  });
  await t.test('later pages recheck access even with a valid cursor', async () => {
    const { nextCursor } = await service.getReceivedReviews(consumer, consumer, { limit: 1 });
    assert.ok(nextCursor);
    const next = { limit: 1, cursor: nextCursor };
    await assert.rejects(service.getReceivedReviews(outsider, consumer, next), businessError('unauthorized'));
    await owner.query('UPDATE tv.users SET is_active=false WHERE id=$1', [consumer]);
    await assert.rejects(service.getReceivedReviews(consumer, consumer, next), businessError('disabled'));
    await assert.rejects(service.getReviewSummary(consumer, consumer), businessError('disabled'));
  });
});
