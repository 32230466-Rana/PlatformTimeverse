// Run with node --test tests/evidence.integration.mjs from backend (Docker required).
// TV_TEST_MIGRATIONS accepts current, origin/develop or origin/feature/totp-two-factor-auth.
// Always start a disposable cluster. Never read the application connection URL.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { EvidenceService } from '../evidence/evidenceService.ts';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';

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
  await owner.query(await sql('drafts/evidence.sql'));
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
  const booking = randomUUID();
  await owner.query(`
    INSERT INTO tv.bookings(id,service_id,provider_id,consumer_id,cancellation_policy_version_id,
                           start_at,end_at,cost_minutes,created_at,acceptance_deadline)
    SELECT $1,$2,$3,$4,id,now()-interval '1 hour',now()-interval '30 minutes',
           60,now()-interval '2 days',now()-interval '36 hours'
    FROM tv.cancellation_policy_versions WHERE version=1`, [booking, serviceId, provider, consumer]);
  await owner.query(`
    SET search_path=pg_catalog,tv;
    INSERT INTO tv.wallets(user_id) SELECT id FROM tv.users;
    INSERT INTO tv.credit_reservations(booking_id,amount_minutes) SELECT id,60 FROM tv.bookings;
    UPDATE tv.bookings SET status='CONFIRMED';
    SELECT tv.act(provider_id,id,'report','provider') FROM tv.bookings;
    SELECT tv.act(consumer_id,id,'report','consumer') FROM tv.bookings;
  `);
  await owner.query("UPDATE tv.users SET role='ADMIN' WHERE id IN ($1,$2)", [consumer,disabled]);
  const reportOf = async id => (await owner.query('SELECT id FROM tv.reports WHERE reporter_id=$1', [id])).rows[0].id;
  return { provider, consumer, admin, disabled, outsider, booking, report: await reportOf(provider), other: await reportOf(consumer) };
}

test('Evidence draft on PostgreSQL 17', async t => {
  const { owner, runtime, baseline } = await isolatedDatabase(t);
  const { provider, consumer, admin, disabled, outsider, booking, report, other } = await fixtures(owner);
  const objects = new Map();
  const storage = {
    async save(source) {
      const key = randomUUID();
      objects.set(key, await buffer(source));
      return key;
    },
    async delete(key) { assert.ok(objects.delete(key)); },
    async open(key) {
      const audit = await owner.query(`
        SELECT FROM tv.audit_logs l JOIN tv.report_attachments a ON a.id=l.entity_id
        WHERE a.storage_key=$1 AND l.action='EVIDENCE_READ'`, [key]);
      assert.ok(audit.rowCount);
      return Readable.from([objects.get(key)]);
    },
  };
  const service = new EvidenceService(runtime, storage);
  const file = { fileName: 'صورة (1).PNG', mimeType: 'image/png', fileSize: '3' };
  const upload = (api = service, actor = provider, id = report) =>
    api.uploadEvidence(actor, id, file, Readable.from([Buffer.from('abc')]));
  const register = (name, mime, size, key = randomUUID(), id = randomUUID()) =>
    runtime.query('SELECT tv.register_evidence($1,$2,$3,$4,$5,$6,$7) AS result',
      [provider, report, id, key, name, mime, size]);
  const hidden = { code: 'NOT_FOUND' };
  const invalid = { code: '22023' };
  const list = (actor, limit = 20, cursor) => service.getAttachments(actor, report, { limit, cursor });
  const denyReads = async (actor, id) => {
    await assert.rejects(service.getAttachmentDetails(actor, id), hidden);
    await assert.rejects(service.downloadEvidence(actor, id), hidden);
  };

  await t.test('only five additional grants, no table or financial access', async () => {
    const after = await executableFunctions(runtime);
    const added = after.filter(row => !baseline.some(old => old.signature === row.signature));
    assert.equal(after.length, baseline.length + 5);
    assert.deepEqual(added.map(row => row.signature).sort(), [
      'attachment_details(uuid,uuid,text)', 'attachments_for(uuid,uuid,integer,text)',
      'authorize_evidence_upload(uuid,uuid)', 'evidence_download(uuid,uuid)',
      'register_evidence(uuid,uuid,uuid,text,text,text,bigint)',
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
    for (const call of ['evidence_key(NULL,NULL)', 'evidence_row(NULL)', 'audit(NULL,NULL,NULL,NULL)']) {
      await assert.rejects(runtime.query('SELECT tv.' + call), { code: '42501' });
    }
  });

  await t.test('all five reject missing, disabled and null identities', async () => {
    await owner.query("UPDATE tv.users SET role='ADMIN' WHERE id=$1", [disabled]);
    for (const actor of [disabled, randomUUID(), null]) {
      for (const call of ['authorize_evidence_upload($1,NULL)', 'attachments_for($1,NULL)',
        'attachment_details($1,NULL,NULL)', 'evidence_download($1,NULL)',
        'register_evidence($1,NULL,NULL,NULL,NULL,NULL,NULL)']) {
        await assert.rejects(runtime.query('SELECT tv.' + call, [actor]), { code: 'TV403' });
      }
    }
  });

  await t.test('raw SQL enforces safe names, type, size and private identity', async () => {
    for (const name of ['../a.png', 'a.b.png', 'NUL.png', 'lpt¹.png', 'x .png', 'a\n.png',
      'a\u202e.png', '😀.png', '𐐀'.repeat(126) + '.png', 'a.jpg', null]) {
      await assert.rejects(register(name, 'image/png', 1), invalid);
    }
    for (const size of [null, 0, 5000001]) await assert.rejects(register('a.png', 'image/png', size), invalid);
    await assert.rejects(register('a.mp4', 'video/mp4', 25000001), invalid);
    await assert.rejects(register('a.svg', 'image/svg+xml', 1), invalid);
    await assert.rejects(register('a.png', 'image/png', 1, '../private'), invalid);
    const same = randomUUID();
    await assert.rejects(register('a.png', 'image/png', 1, same, same), invalid);
    assert.deepEqual((await list(provider)).attachments, []);
  });

  const first = await upload();
  const [key] = objects.keys();
  await t.test('reporter and independent investigator only, owner-only reconciliation', async () => {
    for (const actor of [consumer, outsider, admin]) {
      await assert.rejects(upload(service, actor), hidden);
    }
    assert.equal(objects.size, 1);
    for (const actor of [consumer, outsider]) {
      await assert.rejects(list(actor), hidden);
      await denyReads(actor, first.id);
    }
    const reconcile = (actor, expected) =>
      runtime.query('SELECT tv.attachment_details($1,$2,$3) AS result', [actor, first.id, expected]);
    assert.deepEqual((await reconcile(provider, key)).rows[0].result, first);
    await assert.rejects(reconcile(provider, randomUUID()), { code: 'TV404' });
    await assert.rejects(reconcile(admin, key), { code: 'TV404' });
    await owner.query("UPDATE tv.reports SET status='UNDER_REVIEW' WHERE id=$1", [report]);
    assert.deepEqual((await list(admin)).attachments, [first]);
    assert.deepEqual(await service.getAttachmentDetails(admin, first.id), first);
    const download = await service.downloadEvidence(admin, first.id);
    assert.deepEqual(download.attachment, first);
    assert.equal((await buffer(download.stream)).toString(), 'abc');
    assert.ok(!JSON.stringify(first).includes(key));
    await owner.query("UPDATE tv.users SET role='USER' WHERE id=$1", [admin]);
    await denyReads(admin, first.id);
    await owner.query("UPDATE tv.users SET role='ADMIN' WHERE id=$1", [admin]);
  });

  await t.test('one final slot, concurrent registration and collision safety', async () => {
    await assert.rejects(register('a.png', 'image/png', 1, key), { code: '23505' });
    await assert.rejects(register('a.png', 'image/png', 1, randomUUID(), first.id), { code: '23505' });
    await assert.rejects(register('a.png', 'image/png', 1, randomUUID(), '00000000-0000-0000-0000-000000000000'), invalid);
    await register('cafe\u0301.jpeg', 'image/jpeg', 5000000);
    await register('a.webp', 'image/webp', 1);
    await register('a.mp4', 'video/mp4', 25000000);
    await service.authorizeEvidenceUpload(provider, report);
    const attempts = await Promise.allSettled([1,2].map(() => register('b.webm', 'video/webm', 25000000)));
    assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(attempts.find(r => r.status === 'rejected').reason.code, 'TV409');
    await assert.rejects(upload(), { code: 'CONFLICT' });
    await assert.rejects(register('c.png', 'image/png', 1, key), { code: '23505' });
    assert.equal(objects.size, 1);
  });

  await t.test('microsecond ties, strict boundaries and exhaustion', async () => {
    await owner.query("UPDATE tv.report_attachments SET created_at='2026-01-01T00:00:00.123456Z'");
    const page = await list(provider, 2);
    assert.equal(page.nextCursor, '2026-01-01T00:00:00.123456Z~' + page.attachments[1].id);
    const last = await list(provider, 3, page.nextCursor);
    assert.equal(last.nextCursor, null);
    const ids = [...page.attachments, ...last.attachments].map(a => a.id);
    assert.equal(new Set(ids).size, 5);
    assert.deepEqual(ids, [...ids].sort().reverse());
    const raw = (limit, cursor) => runtime.query('SELECT tv.attachments_for($1,$2,$3,$4)', [provider, report, limit, cursor]);
    await assert.rejects(raw(51, null), invalid);
    await assert.rejects(raw(1, 'bad'), { code: 'P0001', message: 'invalid cursor' });
  });

  await t.test('resolution between preflight and registration rejects and cleans up only the new object', async () => {
    const racing = new EvidenceService(runtime, {
      ...storage,
      async save(source) {
        const saved = await storage.save(source);
        await owner.query("SELECT tv.act($1,$2,'resolve','done',0,false)", [admin, booking]);
        return saved;
      },
    });
    await assert.rejects(upload(racing, consumer, other), { code: 'CONFLICT' });
    assert.deepEqual([...objects.keys()], [key]);
    assert.equal((await owner.query(`SELECT FROM tv.report_attachments a JOIN tv.reports r ON r.id=a.report_id
      WHERE a.delete_after=r.resolved_at+interval '30 days'`)).rowCount, 5);
    await denyReads(admin, first.id);
    await assert.rejects(list(admin), hidden);
    const download = await service.downloadEvidence(provider, first.id);
    assert.equal((await buffer(download.stream)).toString(), 'abc');
  });

  await t.test('deleted and expired objects are concealed even if storage still exists', async () => {
    const second = (await list(provider)).attachments.find(a => a.id !== first.id);
    await owner.query('UPDATE tv.report_attachments SET delete_after=clock_timestamp() WHERE id=$1', [first.id]);
    await owner.query('UPDATE tv.report_attachments SET deleted_at=clock_timestamp() WHERE id=$1', [second.id]);
    await denyReads(provider, first.id);
    await denyReads(provider, second.id);
    assert.equal((await list(provider)).attachments.length, 3);
    assert.ok(objects.has(key));
  });

  await t.test('only successful operations produce evidence audits, without private keys', async () => {
    const logs = (await owner.query("SELECT * FROM tv.audit_logs WHERE action LIKE 'EVIDENCE_%'")).rows;
    for (const [action, count] of Object.entries({ UPLOAD: 5, READ: 2, DETAILS: 1, LIST: 1 })) {
      assert.equal(logs.filter(row => row.action === 'EVIDENCE_' + action).length, count);
    }
    assert.ok(!JSON.stringify(logs).includes(key));
  });
});
