// Run with node --test tests/notifications.integration.mjs from backend (Docker required).
// Set TV_TEST_MIGRATIONS=origin/develop to read that Git snapshot without a checkout.
// Always start a disposable cluster. Never read the application connection URL.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { NotificationService } from '../notifications/notificationService.ts';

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
  await owner.query(await sql('drafts/notifications.sql'));
  return { owner, runtime, baseline };
}

// Fixture writes use the isolated owner connection. All API calls use tv_runtime.
async function account(owner, role = 'USER') {
  const id = randomUUID();
  await owner.query(`
    INSERT INTO tv.users(id, email, password_hash, role)
    VALUES ($1, $2, '$argon2id$fixture', $3)`, [id, id + '@test.invalid', role]);
  return id;
}

async function fixture(owner, userId, type = 'BOOKING', message = 'Example') {
  const id = randomUUID();
  await owner.query(`
    INSERT INTO tv.notifications(id, user_id, type, title, message, deduplication_key)
    VALUES ($1, $2, $3, 'Test', $4, $5)`, [id, userId, type, message, randomUUID()]);
  return id;
}

test('Notifications draft on PostgreSQL 17', async t => {
  const { owner, runtime, baseline } = await isolatedDatabase(t);
  const service = new NotificationService(runtime);

  await t.test('the draft adds only its four wrappers and keeps private access blocked', async () => {
    const before = baseline.map(row => row.signature);
    const wrappers = [
      'mark_all_notifications_read(uuid)',
      'mark_notification_read(uuid,uuid)',
      'notification_unread_count(uuid)',
      'notifications_for(uuid,integer,text,boolean,notification_type)',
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
    const grants = await owner.query(`
      SELECT proname FROM pg_proc, LATERAL aclexplode(coalesce(proacl, acldefault('f',proowner))) acl
      WHERE pronamespace='tv'::regnamespace AND acl.grantee=0`);
    assert.equal(grants.rowCount, 0);
    for (const query of [
      'SELECT * FROM tv.notifications',
      'UPDATE tv.notifications SET read_at=now()',
      'SELECT tv.inbox_for(NULL)',
      'SELECT tv.gate(NULL)',
    ]) {
      await assert.rejects(runtime.query(query), { code: '42501' });
    }
  });

  await t.test('missing, foreign and administrator access preserve recipient isolation', async () => {
    const recipient = await account(owner);
    const id = await fixture(owner, recipient);
    for (const actor of [await account(owner), await account(owner, 'ADMIN')]) {
      assert.deepEqual(await service.getNotifications(actor), { notifications: [], nextCursor: null });
      assert.deepEqual(await service.getUnreadCount(actor), { unreadCount: '0' });
      assert.deepEqual(await service.markAllNotificationsRead(actor), { updatedCount: '0' });
      for (const target of [id, randomUUID()]) {
        await assert.rejects(service.markNotificationRead(actor, target),
          { code: 'P0002', message: 'notification not found' });
      }
    }
    assert.deepEqual(await service.getUnreadCount(recipient), { unreadCount: '1' });
  });

  await t.test('null, nonexistent and disabled actors fail every operation, including later pages', async () => {
    const actor = await account(owner);
    const id = await fixture(owner, actor);
    await fixture(owner, actor);
    const { nextCursor } = await service.getNotifications(actor, { limit: 1 });
    assert.ok(nextCursor);
    await owner.query('UPDATE tv.users SET is_active=false WHERE id=$1', [actor]);
    const denied = { code: 'P0001', message: 'disabled' };
    await assert.rejects(service.getNotifications(actor, { cursor: nextCursor }), denied);
    for (const user of [null, actor, randomUUID()]) {
      for (const query of [
        'SELECT tv.notifications_for($1)',
        'SELECT tv.notification_unread_count($1)',
        'SELECT tv.mark_notification_read($1, $2)',
        'SELECT tv.mark_all_notifications_read($1)',
      ]) {
        await assert.rejects(runtime.query(query, query.includes('$2') ? [user, id] : [user]), denied);
      }
    }
  });

  await t.test('filters precede pagination, counts ignore filters, listing never marks read', async () => {
    const actor = await account(owner);
    const types = ['REMINDER', 'CANCELLATION', 'COMPLETION', 'DISPUTE', 'WISH', 'BOOKING'];
    const message = 'x'.repeat(2001);
    const target = await fixture(owner, actor, 'WISH', message);
    for (const type of types) {
      const id = await fixture(owner, actor, type);
      if (type === 'WISH') await service.markNotificationRead(actor, id);
    }
    const page = await service.getNotifications(actor, { unreadOnly: true, type: 'WISH', limit: 1 });
    assert.equal(page.nextCursor, null);
    assert.equal(page.notifications.length, 1);
    const [item] = page.notifications;
    assert.deepEqual(item, {
      id: target, type: 'WISH', title: 'Test', message, bookingId: null,
      wishId: null, readAt: null, createdAt: item.createdAt,
    });
    const all = await service.getNotifications(actor);
    assert.equal(all.notifications.length, 7);
    assert.deepEqual(new Set(all.notifications.map(row => row.type)), new Set(types));
    assert.deepEqual(await service.getUnreadCount(actor), { unreadCount: '6' });
    assert.deepEqual(await service.markAllNotificationsRead(actor), { updatedCount: '6' });
    assert.deepEqual(await service.getNotifications(actor, { unreadOnly: true }),
      { notifications: [], nextCursor: null });
  });

  await t.test('UTC microseconds, UUID ties, full last page and invalid database inputs', async () => {
    const actor = await account(owner);
    const expected = await owner.query(`
      INSERT INTO tv.notifications(user_id, type, title, message, deduplication_key, created_at)
      SELECT $1, 'BOOKING', 'Test', 'Example', gen_random_uuid()::text,
        '2026-01-01 00:00:00.123456Z'::timestamptz + (i % 2) * interval '1 microsecond'
      FROM generate_series(1, 52) AS i RETURNING id, to_char(created_at, 'US') AS micros`, [actor]);
    const ids = expected.rows.map(row => row.micros + '~' + row.id).sort().reverse();
    assert.equal((await service.getNotifications(actor)).notifications.length, 20);
    const first = await service.getNotifications(actor, { limit: 50 });
    assert.equal(first.notifications.length, 50);
    assert.ok(first.nextCursor);
    const last = await service.getNotifications(actor, { limit: 2, cursor: first.nextCursor });
    assert.equal(last.nextCursor, null);
    const all = [...first.notifications, ...last.notifications];
    assert.deepEqual(all.map(row => row.createdAt.slice(20, 26) + '~' + row.id), ids);
    const query = 'SELECT tv.notifications_for($1,$2,$3,false,NULL)';
    for (const cursor of ['bad', first.nextCursor.replace('01-01', '02-30'),
      first.nextCursor.replace('T00:', 'T24:'), first.nextCursor.replace('~', '/'),
      first.nextCursor.slice(0, 28) + '11111111-1111-0111-1111-111111111111']) {
      await assert.rejects(runtime.query(query, [actor, 1, cursor]), { code: 'P0001', message: 'invalid cursor' });
    }
    for (const limit of [null, 0, 51]) {
      await assert.rejects(runtime.query(query, [actor, limit, null]), { code: '22023' });
    }
  });

  await t.test('invalid stored text and reversed timestamps fail closed', async () => {
    const actor = await account(owner);
    const id = await fixture(owner, actor, 'BOOKING', '\u00a0\t');
    await assert.rejects(service.getNotifications(actor), { code: '22000' });
    await owner.query("UPDATE tv.notifications SET message='OK', title=$2 WHERE id=$1",
      [id, String.fromCodePoint(0x1f600).repeat(76)]);
    await assert.rejects(service.getNotifications(actor), { code: '22000' });
    await owner.query("UPDATE tv.notifications SET title='OK', read_at=created_at-interval '1 second' WHERE id=$1", [id]);
    await assert.rejects(service.getNotifications(actor), { code: '22000' });
    await assert.rejects(service.markNotificationRead(actor, id), { code: '22000' });
  });

  await t.test('simultaneous reads preserve the first timestamp and bulk reads count changes once', async () => {
    const actor = await account(owner);
    const id = await fixture(owner, actor);
    const read = () => service.markNotificationRead(actor, id);
    const [first, second] = await Promise.all([read(), read()]);
    assert.deepEqual(first, second);
    await fixture(owner, actor);
    await fixture(owner, actor);
    const bulk = () => service.markAllNotificationsRead(actor);
    const results = await Promise.all([bulk(), bulk()]);
    assert.deepEqual(results.map(row => row.updatedCount).sort(), ['0', '2']);
    assert.deepEqual(await bulk(), { updatedCount: '0' });
    assert.deepEqual(await read(), first);
    assert.deepEqual(await service.getUnreadCount(actor), { unreadCount: '0' });
  });

  await t.test('an insert after the bulk update snapshot remains unread', async () => {
    const actor = await account(owner);
    const id = await fixture(owner, actor);
    const blocker = await owner.connect();
    let update, insert;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM tv.notifications WHERE id=$1 FOR UPDATE', [id]);
      update = service.markAllNotificationsRead(actor);
      // Wait for the update to reach the locked row before starting the insert.
      for (let attempt = 0; ; attempt++) {
        const waiting = await owner.query(`
          SELECT 1 FROM pg_stat_activity WHERE usename='tv_runtime'
          AND $1 = ANY(pg_blocking_pids(pid))`, [blocker.processID]);
        if (waiting.rowCount) break;
        assert.ok(attempt < 100, 'bulk update did not reach the row lock');
        await delay(20);
      }
      insert = fixture(owner, actor);
      // gate locks the account, so the insert's foreign key check waits for the update.
      for (let attempt = 0; ; attempt++) {
        const waiting = await owner.query(`
          SELECT 1 FROM pg_stat_activity AS writer
          JOIN pg_stat_activity AS reader ON reader.pid = ANY(pg_blocking_pids(writer.pid))
          WHERE reader.usename = 'tv_runtime' AND writer.query LIKE '%INSERT INTO tv.notifications%'`);
        if (waiting.rowCount) break;
        assert.ok(attempt < 100, 'insert did not overlap the bulk update');
        await delay(20);
      }
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    assert.deepEqual(await update, { updatedCount: '1' });
    const newId = await insert;
    const remaining = await service.getNotifications(actor, { unreadOnly: true });
    assert.deepEqual(remaining.notifications.map(row => row.id), [newId]);
  });
});
