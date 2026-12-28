// Run with node --test tests/chat.integration.mjs from backend (Docker required).
// TV_TEST_MIGRATIONS accepts current, origin/develop or origin/feature/totp-two-factor-auth.
// Always start a disposable cluster. Never read the application connection URL.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { ChatService } from '../chat/chatService.ts';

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
  await owner.query(await sql('drafts/chat.sql'));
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
  const [pending, disputed, open, closed] = bookings;
  await owner.query("UPDATE tv.bookings SET status='CONFIRMED' WHERE id <> $1", [pending]);
  await owner.query("UPDATE tv.bookings SET status='AWAITING_COMPLETION' WHERE id IN ($1,$2)", [closed, disputed]);
  await owner.query("UPDATE tv.bookings SET status='DISPUTED' WHERE id=$1", [disputed]);
  await owner.query("UPDATE tv.conversations SET created_at='2026-01-01T00:00:00.123456Z'");
  return { provider, consumer, outsider, admin, disabled, pending, disputed, open, closed };
}

test('Chat draft on PostgreSQL 17', async t => {
  const { owner, runtime, baseline } = await isolatedDatabase(t);
  const service = new ChatService(runtime);
  const { provider, consumer, outsider, admin, disabled, pending, disputed, open, closed } = await fixtures(owner);
  const page = { limit: 50 };
  const missing = { code: 'P0002' };
  const denied = message => ({ code: 'P0001', message });
  const thread = (await service.getConversationForBooking(provider, open)).id;
  const investigation = (await service.getConversationForBooking(consumer, disputed)).id;
  const send = (actor, content) => service.sendMessage(actor, thread, { content });
  const read = throughMessageId => service.markMessagesRead(consumer, thread, { throughMessageId });

  await t.test('only seven new grants and no direct access', async () => {
    const before = baseline.map(row => row.signature);
    const wrappers = [
      'conversation_details(uuid,uuid)', 'conversation_for_booking(uuid,uuid)',
      'conversations_for(uuid,integer,text)', 'messages_for(uuid,uuid,integer,text)',
      'dispute_messages(uuid,uuid,integer,text)', 'send_message(uuid,uuid,text)',
      'mark_messages_read(uuid,uuid,uuid)',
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
    await assert.rejects(runtime.query('SELECT * FROM tv.messages'), { code: '42501' });
    await assert.rejects(runtime.query('SELECT tv.chat(NULL,NULL)'), { code: '42501' });
    const publicGrants = await owner.query(`
      SELECT proname FROM pg_proc, LATERAL aclexplode(coalesce(proacl, acldefault('f',proowner))) acl
      WHERE pronamespace='tv'::regnamespace AND acl.grantee=0`);
    assert.equal(publicGrants.rowCount, 0);
  });

  await t.test('all seven interfaces reject disabled, missing and null actors', async () => {
    for (const actor of [disabled, randomUUID(), null]) {
      const blocked = denied('disabled');
      await assert.rejects(service.getConversations(actor, page), blocked);
      await assert.rejects(service.getConversationDetails(actor, thread), blocked);
      await assert.rejects(service.getConversationForBooking(actor, open), blocked);
      await assert.rejects(service.getMessages(actor, thread, page), blocked);
      await assert.rejects(send(actor, 'test'), blocked);
      await assert.rejects(service.markMessagesRead(actor, thread, { throughMessageId: randomUUID() }), blocked);
      await assert.rejects(service.getDisputeMessages(actor, disputed, page), blocked);
    }
  });

  await t.test('private threads stay private even for administrators', async () => {
    for (const actor of [outsider, admin]) {
      assert.deepEqual(await service.getConversations(actor, page), { conversations: [], nextCursor: null });
      await assert.rejects(service.getConversationDetails(actor, investigation), missing);
      await assert.rejects(service.getConversationForBooking(actor, disputed), missing);
      await assert.rejects(service.getMessages(actor, investigation, page), denied('private'));
      await assert.rejects(send(actor, 'test'), missing);
      await assert.rejects(service.markMessagesRead(actor, thread, { throughMessageId: randomUUID() }), missing);
    }
    await assert.rejects(service.getConversationForBooking(provider, pending), missing);
  });

  await t.test('conversation pagination handles ties and validates raw SQL inputs', async () => {
    const first = await service.getConversations(provider, page);
    assert.equal(first.conversations.length, 50);
    assert.equal(first.nextCursor, '2026-01-01T00:00:00.123456Z~' + first.conversations[49].id);
    const last = await service.getConversations(provider, { ...page, cursor: first.nextCursor });
    assert.equal(last.nextCursor, null);
    assert.equal(new Set([...first.conversations, ...last.conversations].map(c => c.id)).size, 54);
    for (const cursor of ['bad', first.nextCursor.replace('01-01', '02-31'), first.nextCursor.replace('Z', 'X')]) {
      await assert.rejects(runtime.query('SELECT tv.messages_for($1,$2,1,$3)', [provider, thread, cursor]),
        denied('invalid cursor'));
    }
    for (const limit of [null, 0, 51]) {
      await assert.rejects(runtime.query('SELECT tv.conversations_for($1,$2,NULL)', [provider, limit]), { code: '22023' });
    }
  });

  await t.test('exact sends and UTF-16 limits', async () => {
    const content = '😀'.repeat(2000);
    const sent = await send(provider, ' ' + content + ' ');
    assert.equal(sent.content, content);
    assert.equal(sent.readAt, null);
    for (const body of [null, '', '\uFEFF', content + 'a', 'a'.repeat(4001)]) {
      await assert.rejects(runtime.query('SELECT tv.send_message($1,$2,$3)', [provider, thread, body]), { code: '22023' });
    }
    assert.deepEqual((await service.getMessages(consumer, thread, page)).messages, [sent]);
    const results = await Promise.all([send(provider, 'one'), send(provider, 'two')]);
    assert.notEqual(results[0].id, results[1].id);
    assert.deepEqual(results.map(m => m.content), ['one', 'two']);
  });

  await t.test('receipt boundaries are inclusive, thread-local, recipient-only and safe to replay', async () => {
    const other = await service.sendMessage(provider, investigation, { content: 'evidence' });
    await assert.rejects(read(other.id), missing);
    await owner.query("UPDATE tv.messages SET created_at='2026-01-01T00:00:00.123456Z' WHERE conversation_id=$1", [thread]);
    const outgoing = await send(consumer, 'reply');
    const history = () => service.getMessages(consumer, thread, page);
    const count = async () => (await service.getConversationDetails(consumer, thread)).unreadCount;
    const messages = (await history()).messages;
    assert.equal(await count(), 3);
    const results = await Promise.all([read(messages[2].id), read(messages[2].id)]);
    assert.deepEqual(results.map(r => r.updatedCount).sort(), [0, 2]);
    assert.equal(await count(), 1);
    const stamped = (await history()).messages;
    assert.ok(stamped[2].readAt);
    assert.equal(stamped[1].readAt, null);
    assert.equal((await read(outgoing.id)).updatedCount, 1);
    assert.equal((await read(outgoing.id)).updatedCount, 0);
    const final = (await history()).messages;
    assert.equal(final[0].readAt, null);
    assert.equal(final[2].readAt, stamped[2].readAt);
    assert.equal(await count(), 0);
    assert.equal((await service.getConversationDetails(provider, thread)).unreadCount, 1);
  });

  await t.test('closed threads retain history and receipts but refuse sends', async () => {
    const id = (await service.getConversationForBooking(provider, closed)).id;
    const sent = await service.sendMessage(consumer, id, { content: 'before closing' });
    await owner.query("UPDATE tv.bookings SET status='COMPLETED', completed_at=now(), provider_completed_at=end_at WHERE id=$1", [closed]);
    assert.ok((await service.getConversationDetails(provider, id)).closedAt);
    await assert.rejects(service.sendMessage(provider, id, { content: 'late' }), denied('closed'));
    assert.deepEqual((await service.getMessages(provider, id, page)).messages, [sent]);
    assert.equal((await service.markMessagesRead(provider, id, { throughMessageId: sent.id })).updatedCount, 1);
  });

  await t.test('only independent admins investigate, with one audit per page including exhaustion', async () => {
    await assert.rejects(service.getDisputeMessages(outsider, disputed, page), denied('admin'));
    await assert.rejects(service.getDisputeMessages(admin, open, page), missing);
    await owner.query("UPDATE tv.users SET role='ADMIN' WHERE id=$1", [consumer]);
    await assert.rejects(service.getDisputeMessages(consumer, disputed, page), missing);
    await owner.query(`
      INSERT INTO tv.messages(conversation_id,sender_id,content,created_at)
      SELECT $1,$2,'history','2026-01-01T00:00:00.123456Z'::timestamptz + (n % 2) * interval '1 microsecond'
      FROM generate_series(1,50) n`, [investigation, provider]);
    const investigate = cursor => service.getDisputeMessages(admin, disputed, { ...page, cursor });
    const first = await investigate();
    assert.equal(first.messages.length, 50);
    assert.equal(first.nextCursor, '2026-01-01T00:00:00.123456Z~' + first.messages[49].id);
    assert.deepEqual(first.messages, (await service.getMessages(consumer, investigation, page)).messages);
    const last = await investigate(first.nextCursor);
    assert.equal(last.messages.length, 1);
    assert.equal(last.nextCursor, null);
    const end = await investigate(last.messages[0].createdAt + '~' + last.messages[0].id);
    assert.deepEqual(end, { bookingId: disputed, conversationId: investigation, messages: [], nextCursor: null });
    assert.equal((await service.getConversationDetails(consumer, investigation)).unreadCount, 51);
    const audit = await owner.query(`
      SELECT actor_user_id FROM tv.audit_logs WHERE action='INVESTIGATE'
        AND entity_type='conversations' AND entity_id=$1`, [investigation]);
    assert.deepEqual(audit.rows.map(row => row.actor_user_id), [admin, admin, admin]);
  });
});
