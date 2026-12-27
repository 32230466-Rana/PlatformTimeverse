// Run with node --test tests/audit.integration.mjs from backend (Docker required).
// TV_TEST_MIGRATIONS accepts current, origin/develop or origin/feature/totp-two-factor-auth.
// Always start a disposable cluster. Never read the application connection URL.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { AuditService } from '../audit/auditService.ts';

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
  await owner.query(await sql('drafts/audit.sql'));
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

async function event(db, values = {}) {
  const { actor = null, action = 'TEST', type = 'services', entity = null, request = null,
    outcome = 'SUCCESS', old = null, updated = null, time = '2026-01-01T00:00:00.123456Z' } = values;
  const { rows } = await db.query(`
    INSERT INTO tv.audit_logs(actor_user_id,action,entity_type,entity_id,request_id,
                              outcome,old_values,new_values,created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [actor, action, type, entity, request, outcome, old, updated, time]);
  return rows[0].id;
}

test('Audit draft on PostgreSQL 17', async t => {
  const { owner, runtime, baseline } = await isolatedDatabase(t);
  const service = new AuditService(runtime);
  const admin = await account(owner, 'ADMIN');
  const user = await account(owner);
  const list = query => service.getAuditLogs(admin, query);
  const details = id => service.getAuditLogDetails(admin, id);
  const rawList = (filters, limit = 20, cursor = null) => runtime.query(
    'SELECT tv.audit_logs_for($1,$2,$3,$4) AS result', [admin, JSON.stringify(filters), limit, cursor]);
  const emptyPage = { auditLogs: [], nextCursor: null };

  await t.test('the draft adds only its two wrappers and keeps private access blocked', async () => {
    const before = baseline.map(row => row.signature);
    const wrappers = ['audit_log_details(uuid,uuid)', 'audit_logs_for(uuid,jsonb,integer,text)'];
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
      'SELECT * FROM tv.audit_logs',
      'INSERT INTO tv.audit_logs DEFAULT VALUES',
      'UPDATE tv.audit_logs SET action=action',
      'DELETE FROM tv.audit_logs',
      'TRUNCATE tv.audit_logs',
      "SELECT tv.audit(NULL,'TEST','test',NULL)",
      'SELECT tv.category_activity(NULL,now())',
      'SELECT tv.gate(NULL)',
    ]) {
      await assert.rejects(runtime.query(query), { code: '42501' });
    }
  });

  await t.test('each successful read appends one minimal event after selection', async () => {
    const accesses = async () => (await owner.query(`
      SELECT id, actor_user_id, action, entity_type, entity_id, outcome, old_values, new_values, request_id
      FROM tv.audit_logs WHERE actor_user_id=$1 ORDER BY created_at, id`, [admin])).rows;
    assert.deepEqual(await list({ actorUserId: admin }), emptyPage);
    const [first] = await accesses();
    assert.equal(first.action, 'AUDIT_LIST');
    assert.equal(first.entity_id, null);
    assert.equal((await details(first.id)).id, first.id);
    assert.deepEqual(await list({ search: 'private-search-text' }), emptyPage);
    const rows = await accesses();
    assert.equal(rows.length, 3);
    const detail = rows.find(row => row.action === 'AUDIT_DETAIL');
    assert.equal(detail.entity_id, first.id);
    for (const row of rows) {
      assert.equal(row.entity_type, 'audit_logs');
      assert.equal(row.outcome, 'SUCCESS');
      assert.equal(row.old_values, null);
      assert.equal(row.new_values, null);
      assert.equal(row.request_id, null);
    }
    assert.ok(!JSON.stringify(rows).includes('private-search-text'));
    await assert.rejects(details(randomUUID()), { code: 'P0002' });
    assert.deepEqual(await accesses(), rows);

    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT tv.audit_log_details($1,$2)', [admin, first.id]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    assert.deepEqual(await accesses(), rows);
  });

  await t.test('null, missing, non-admin, disabled and demoted callers cannot investigate', async () => {
    const id = await event(owner);
    const investigator = await account(owner, 'ADMIN');
    const first = await service.getAuditLogs(investigator, { limit: 1 });
    assert.ok(first.nextCursor);
    await owner.query("UPDATE tv.users SET role='USER' WHERE id=$1", [investigator]);
    const disabled = await account(owner, 'ADMIN');
    await owner.query('UPDATE tv.users SET is_active=false WHERE id=$1', [disabled]);
    for (const [actor, message] of [[null, 'admin'], [user, 'admin'], [investigator, 'admin'],
      [disabled, 'disabled'], [randomUUID(), 'disabled']]) {
      const error = { code: 'P0001', message };
      await assert.rejects(runtime.query('SELECT tv.audit_logs_for($1,$2,1,$3)',
        [actor, { actorUserId: admin }, first.nextCursor]), error);
      await assert.rejects(runtime.query('SELECT tv.audit_log_details($1,$2)', [actor, id]), error);
    }
  });

  await t.test('exact filters, literal search, UTC microseconds and system events', async () => {
    const entity = randomUUID();
    const request = randomUUID();
    const fields = { actor: user, action: 'FILE_READ', type: 'attachments', entity, request, outcome: 'FAILURE' };
    const id = await event(owner, { ...fields, old: { secret: 'hidden-content' } });
    await event(owner, { ...fields, time: '2026-01-01T00:00:00.123457Z' });
    const filters = { actorUserId: user, action: fields.action, entityType: fields.type,
      entityId: entity, requestId: request, outcome: fields.outcome, search: '  Le_Re ',
      from: '2026-01-01T00:00:00.123456Z', to: '2026-01-01T00:00:00.123457Z' };
    const result = await list(filters);
    assert.deepEqual(result, { nextCursor: null, auditLogs: [{ id, actorUserId: user,
      action: fields.action, entityType: fields.type, entityId: entity, requestId: request,
      outcome: 'FAILURE', createdAt: filters.from }] });
    for (const change of [{ actorUserId: admin }, { action: 'file_read' }, { entityType: 'Attachments' },
      { entityId: randomUUID() }, { requestId: randomUUID() }, { outcome: 'SUCCESS' },
      { search: 'FI_E' }, { search: 'FI%' }, { search: 'hidden-content' }]) {
      assert.deepEqual(await list({ ...filters, ...change }), emptyPage);
    }
    const raw = await rawList({ action: ' FILE_READ ', search: ' ATTaCH ', from: '2026-01-01T00:00:00.1Z' });
    assert.equal(raw.rows[0].result.auditLogs.length, 2);
    const systemId = await event(owner, { action: 'SYSTEM_EVENT' });
    const system = await details(systemId);
    assert.equal(system.actorUserId, null);
    assert.equal(system.entityId, null);
    assert.equal(system.requestId, null);
  });

  await t.test('SQL independently rejects invalid filter shapes, labels, Unicode and dates', async () => {
    const invalid = { code: 'P0001', message: 'invalid filters' };
    for (const filters of [null, [], 42, { adminId: admin }, { action: null }, { entityId: 3 },
      { actorUserId: user.replaceAll('-', '') }, { requestId: 'bad' }, { search: 'x' },
      { action: 'contains spaces' }, { entityType: '9abc' }, { outcome: 'success' },
      { search: 'x'.repeat(101) }, { search: String.fromCodePoint(0x1f600).repeat(51) },
      { from: '0000-01-01T00:00:00Z' }, { from: '2026-02-30T00:00:00Z' },
      { to: '2026-01-01T00:00:00.1234567Z' }, { from: '2026-01-01T24:00:00Z' },
      { from: '2026-01-01T00:00:00Z', to: '2026-01-01T00:00:00.0Z' }]) {
      await assert.rejects(rawList(filters), invalid);
    }
    for (const control of ['\t', '\n', '\u200b', '\u2028', '\u202e', '\ufeff', '\u{e0001}']) {
      await assert.rejects(rawList({ search: control + 'test' }), invalid);
    }
    for (const limit of [0, 51, null]) await assert.rejects(rawList({}, limit), invalid);
    await assert.rejects(runtime.query('SELECT tv.audit_logs_for($1,NULL,20,NULL)', [admin]), invalid);
  });

  await t.test('only exact successful service category changes leave the database', async () => {
    const old = { category: randomUUID() };
    const updated = { category: randomUUID() };
    const change = { action: 'RECLASSIFY', entity: randomUUID(), old, updated };
    const approved = await details(await event(owner, change));
    assert.deepEqual(approved.oldValues, old);
    assert.deepEqual(approved.newValues, updated);

    for (const override of [{ action: 'LOGIN' }, { type: 'users' }, { outcome: 'FAILURE' },
      { entity: null }, { old: null }, { updated: old }, { old: { category: 'bad' } },
      { updated: { ...updated, token: 'private' } }, { old: { storageKey: 'private' } }]) {
      const id = await event(owner, { ...change, ...override });
      const log = await details(id);
      assert.equal(log.oldValues, null);
      assert.equal(log.newValues, null);
      assert.ok(!JSON.stringify(log).includes('private'));
    }
  });

  await t.test('invalid stored labels and dates fail closed for both endpoints', async () => {
    for (const fields of [{ action: 'private text' }, { type: 'invalid/type' },
      { time: '0001-01-01 BC' }, { time: '10000-01-01' }]) {
      const requestId = randomUUID();
      const id = await event(owner, { ...fields, request: requestId });
      await assert.rejects(details(id), { code: '22000' });
      await assert.rejects(list({ requestId }), { code: '22000' });
    }
  });

  await t.test('keyset pagination handles ties, lookahead and a concurrent insert', async () => {
    const action = 'PAGE_TEST';
    const { rows } = await owner.query(`
      INSERT INTO tv.audit_logs(action, entity_type, outcome, created_at)
      SELECT $1, 'users', 'SUCCESS',
        '2026-01-01T00:00:00.123456Z'::timestamptz + (i % 2) * interval '1 microsecond'
      FROM generate_series(1, 52) AS i
      RETURNING id, to_char(created_at, 'US') AS micros`, [action]);
    const expected = rows.map(row => row.micros + '~' + row.id).sort().reverse();
    const writer = await owner.connect();
    let first;
    try {
      await writer.query('BEGIN');
      await event(writer, { action, time: '2026-01-01T00:00:00.123458Z' });
      first = await list({ action, limit: 50 });
      await writer.query('COMMIT');
    } catch (error) {
      await writer.query('ROLLBACK');
      throw error;
    } finally {
      writer.release();
    }
    assert.equal(first.auditLogs.length, 50);
    assert.ok(first.nextCursor);
    const last = await list({ action, limit: 2, cursor: first.nextCursor });
    assert.equal(last.nextCursor, null);
    const all = [...first.auditLogs, ...last.auditLogs];
    assert.deepEqual(all.map(row => row.createdAt.slice(20, 26) + '~' + row.id), expected);
    const tail = all.at(-1);
    assert.deepEqual(await list({ action, cursor: tail.createdAt + '~' + tail.id }), emptyPage);
    for (const cursor of ['bad', first.nextCursor.replace('2026', '0000'),
      first.nextCursor.replace('01-01', '02-30'), first.nextCursor.replace('~', '/'),
      first.nextCursor.slice(0, 28) + '11111111-1111-0111-1111-111111111111']) {
      await assert.rejects(rawList({}, 20, cursor), { code: 'P0001', message: 'invalid cursor' });
    }
  });

  await t.test('original immutability triggers still reject even owner writes', async () => {
    const id = await event(owner);
    const immutable = { code: 'P0001', message: 'immutable audit_logs' };
    await assert.rejects(owner.query('UPDATE tv.audit_logs SET action=action WHERE id=$1', [id]), immutable);
    await assert.rejects(owner.query('DELETE FROM tv.audit_logs WHERE id=$1', [id]), immutable);
    await assert.rejects(owner.query('TRUNCATE tv.audit_logs'), immutable);
    assert.equal((await details(id)).id, id);
  });
});
