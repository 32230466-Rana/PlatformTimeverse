import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sweepStaleUploads } from '../evidence/evidenceTemp.ts';
import { createEvidenceUpload, type UploadOptions } from '../evidence/evidenceUpload.ts';
import { createEvidenceRouter } from '../evidence/evidenceRoutes.ts';
import { test, type TestContext } from 'node:test';
import pg from 'pg';
import express from 'express';
import { once } from 'node:events';
import { createEvidenceController, type EvidenceIdentity } from '../evidence/evidenceController.ts';
import { EvidenceService } from '../evidence/evidenceService.ts';
import { randomUUID } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { createEvidenceStorage } from '../evidence/evidenceStorage.ts';
import { MemoryEvidenceStorage } from './memoryEvidenceStorage.ts';
import {
  attachmentParamsSchema,
  attachmentSchema,
  evidencePaginationSchema,
  evidenceUploadSchema,
  fileSizeSchema,
  reportParamsSchema,
} from '../evidence/evidenceValidation.ts';

const reportId = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const createdAt = '2026-12-21T12:00:00.123456Z';
const cursor = createdAt + '~' + id;
const image = { fileName: 'photo.jpg', mimeType: 'image/jpeg', fileSize: '5000000' };
const attachment = { ...image, id, reportId, createdAt };

const actor = '33333333-3333-4333-8333-333333333333';
const grant = { authorized: true, reporterId: actor, reportId };
const file = evidenceUploadSchema.parse({ ...image, fileSize: '3' });
const saved = { ...attachment, ...file };

function fixture(t: TestContext) {
  const pool = new pg.Pool();
  t.after(() => pool.end());
  const storage = createEvidenceStorage(new MemoryEvidenceStorage());
  const save = t.mock.method(storage, 'save');
  const open = t.mock.method(storage, 'open');
  const remove = t.mock.method(storage, 'delete');
  const calls: [string, unknown[]][] = [];
  const replies: ((values: unknown[]) => unknown)[] = [];
  t.mock.method(pool, 'query', async (sql: string, values: unknown[]) => {
    calls.push([sql, values]);
    const reply = replies.shift();
    if (!reply) throw new Error('Unexpected query');
    return { rows: [{ result: await reply(values) }] };
  });
  const service = new EvidenceService(pool, storage);
  const upload = () => service.uploadEvidence(actor, reportId, file, Readable.from('abc'));
  return { service, storage, save, open, remove, calls, replies, upload };
}

type Handler = keyof ReturnType<typeof createEvidenceController>;

async function controllerFixture(t: TestContext) {
  const mock = fixture(t);
  const state = {
    identity: { id: actor, role: 'USER' } as EvidenceIdentity | null | Error,
    upload: undefined as unknown,
    params: { attachmentId: id } as Record<string, string>,
  };
  const controller = createEvidenceController(mock.service, async () => {
    if (state.identity instanceof Error) throw state.identity;
    return state.identity;
  });
  // Exercise Express response and socket behavior without mounting application routes.
  const app = express();
  let handler: Handler = 'getAttachmentDetails';
  app.use(express.json());
  app.use((req, res) => {
    req.params = state.params;
    res.locals.evidenceUpload = state.upload;
    return controller[handler](req, res);
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port + '/';
  function request(method: Handler, query = '', body?: unknown) {
    handler = method;
    return fetch(url + query, {
      method: method === 'uploadEvidence' ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  return { ...mock, state, request };
}

test('controller uses inspected streams and returns only public metadata', async t => {
  const { state, replies, request, calls } = await controllerFixture(t);
  state.params = { reportId };
  state.upload = { metadata: file, stream: Readable.from('abc') };
  replies.push(() => grant, args => ({ ...saved, id: args[2] }));
  const created = await request('uploadEvidence');
  assert.equal(created.status, 201);
  const result = { ...saved, id: calls[1][1][2] };
  assert.deepEqual(await created.json(), result);
  assert.deepEqual(calls[0][1], [actor, reportId]);
  state.upload = undefined;
  const page = { attachments: [saved], nextCursor: null };
  replies.push(() => page, () => saved);
  const list = await request('getAttachments', '?limit=10');
  assert.deepEqual(await list.json(), page);
  assert.deepEqual(calls[2][1], [actor, reportId, 10, null]);
  state.params = { attachmentId: id };
  const details = await request('getAttachmentDetails');
  assert.deepEqual(await details.json(), saved);
  assert.equal(details.headers.get('cache-control'), 'private, no-store');
});

test('every controller requires verified identity and fails closed on resolver errors', async t => {
  const { state, request, calls } = await controllerFixture(t);
  state.identity = null;
  for (const method of ['uploadEvidence', 'getAttachments', 'getAttachmentDetails', 'downloadEvidence'] as const) {
    assert.equal((await request(method, '?actorId=' + actor)).status, 401);
  }
  state.identity = { id: 'bad', role: 'ADMIN' };
  assert.equal((await request('downloadEvidence')).status, 401);
  state.identity = new Error('secret');
  const response = await request('getAttachmentDetails');
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'Evidence request failed' });
  assert.equal(calls.length, 0);
});

test('controller rejects client metadata, forged fields, invalid parameters and cursors', async t => {
  const { state, request, calls } = await controllerFixture(t);
  state.params = { reportId };
  assert.equal((await request('uploadEvidence')).status, 400);
  assert.equal((await request('getAttachments', '?cursor=bad')).status, 400);
  const stream = Readable.from('abc');
  state.upload = { metadata: file, stream };
  assert.equal((await request('uploadEvidence', '', { ...file, actorId: id })).status, 400);
  assert.equal(stream.destroyed, true);
  state.params = { attachmentId: 'bad' };
  assert.equal((await request('downloadEvidence')).status, 400);
  state.params = { attachmentId: id };
  assert.equal((await request('getAttachmentDetails', '?storageKey=secret')).status, 400);
  assert.equal(calls.length, 0);
});

test('controller conceals database errors, unknown fields and private keys', async t => {
  const { replies, request, state, open } = await controllerFixture(t);
  for (const [code, status] of [['TV403', 403], ['TV404', 404], ['08006', 500]] as const) {
    replies.push(() => { throw { code, detail: 'secret' }; });
    const response = await request('downloadEvidence');
    assert.equal(response.status, status);
    assert.doesNotMatch(await response.text(), /secret|TV403|TV404|08006/);
  }
  assert.equal(open.mock.callCount(), 0);
  replies.push(() => ({ ...saved, storageKey: 'secret' }));
  const response = await request('getAttachmentDetails');
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'Evidence request failed' });
  state.params = { reportId };
  state.upload = { metadata: file, stream: Readable.from('abc') };
  replies.push(() => { throw { code: 'TV409' }; });
  assert.equal((await request('uploadEvidence')).status, 409);
});

test('controller streams authorized bytes privately as an attachment', async t => {
  const { storage, request, replies } = await controllerFixture(t);
  const key = await storage.save(Readable.from('abc'));
  replies.push(() => ({ attachment: saved, storageKey: key }));
  const response = await request('downloadEvidence');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('content-disposition') ?? '', /^attachment; filename=(?:photo\.jpg|"photo\.jpg")$/);
  assert.equal(response.headers.get('content-type'), 'image/jpeg');
  assert.equal(response.headers.get('content-length'), '3');
  assert.doesNotMatch(JSON.stringify([...response.headers]), new RegExp(key));
  assert.equal(await response.text(), 'abc');
});

test('early stream errors produce sanitized JSON without download headers', async t => {
  const { request, replies, open } = await controllerFixture(t);
  replies.push(() => ({ attachment: saved, storageKey: id }));
  open.mock.mockImplementation(async () => Readable.from((async function* () {
    throw new Error('secret');
  })()));
  const response = await request('downloadEvidence');
  assert.equal(response.status, 500);
  assert.equal(response.headers.has('content-disposition'), false);
  assert.deepEqual(await response.json(), { error: 'Evidence request failed' });
});

test('late stream failures abort a partial response without appending JSON', { timeout: 5000 }, async t => {
  const { request, replies, open } = await controllerFixture(t);
  const source = new PassThrough();
  replies.push(() => ({ attachment: saved, storageKey: id }));
  open.mock.mockImplementation(async () => source);
  source.write('a');
  const response = await request('downloadEvidence');
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  assert.equal(Buffer.from((await reader.read()).value!).toString(), 'a');
  source.destroy(new Error('secret'));
  await assert.rejects(reader.read());
});

test('client cancellation releases a stalled storage stream', { timeout: 5000 }, async t => {
  const { request, replies, open } = await controllerFixture(t);
  const source = new PassThrough();
  const closed = once(source, 'close');
  replies.push(() => ({ attachment: saved, storageKey: id }));
  open.mock.mockImplementation(async () => source);
  source.write('a');
  const response = await request('downloadEvidence');
  await response.body!.cancel();
  await closed;
  assert.equal(source.destroyed, true);
});

test('upload authorizes first and registers the exact private object with bound parameters', async t => {
  const { upload, replies, calls, save, storage } = fixture(t);
  replies.push(() => {
    assert.equal(save.mock.callCount(), 0);
    return grant;
  }, async values => {
    assert.equal(await storage.exists(String(values[3])), true);
    return { ...saved, id: values[2] };
  });
  const result = await upload();
  const key = String(calls[1][1][3]);
  assert.notEqual(result.id, key);
  assert.deepEqual(result, { ...saved, id: result.id });
  assert.deepEqual(calls, [
    ['SELECT tv.authorize_evidence_upload($1::uuid, $2::uuid) AS result', [actor, reportId]],
    ['SELECT tv.register_evidence($1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text, $7::bigint) AS result',
      [actor, reportId, result.id, key, file.fileName, file.mimeType, '3']],
  ]);
});

test('missing, denied and mismatched grants never reach storage', async t => {
  const { replies, service, upload, save, open } = fixture(t);
  for (const result of [null, { ...grant, authorized: false }, { ...grant, reporterId: id },
    { ...grant, reportId: actor }, { ...grant, storageKey: id }]) {
    replies.push(() => result);
    await assert.rejects(upload());
  }
  for (const result of [null, { attachment: saved, storageKey: '../bad' },
    { attachment: { ...saved, id: actor }, storageKey: id }, { attachment: saved, storageKey: id, extra: true }]) {
    replies.push(() => result);
    await assert.rejects(service.downloadEvidence(actor, id));
  }
  assert.equal(save.mock.callCount(), 0);
  assert.equal(open.mock.callCount(), 0);
});

test('short, oversized and failed writes prevent registration', async t => {
  const { service, calls, replies, save, upload } = fixture(t);
  for (const body of ['ab', 'abcd']) {
    replies.push(() => grant);
    await assert.rejects(service.uploadEvidence(actor, reportId, file, Readable.from(body)), /storage failed/);
  }
  save.mock.mockImplementation(async () => { throw new Error('private path'); });
  replies.push(() => grant);
  await assert.rejects(upload(), { message: 'Evidence storage failed' });
  assert.equal(calls.length, 3);
  assert.ok(calls.every(([sql]) => sql.includes('authorize_evidence_upload')));
});

test('confirmed rejection cleans up only the new file and reports cleanup failure safely', async t => {
  const { replies, storage, upload, remove, calls } = fixture(t);
  const reject = () => { throw { code: 'TV409', detail: 'private key' }; };
  replies.push(() => grant, reject);
  await assert.rejects(upload(), /Report closed/);
  const key = String(calls[1][1][3]);
  assert.deepEqual(remove.mock.calls[0].arguments, [key]);
  assert.equal(await storage.exists(key), false);
  remove.mock.mockImplementation(async () => { throw new Error('private path'); });
  replies.push(() => grant, reject);
  await assert.rejects(upload(), { message: 'Evidence cleanup pending' });
  assert.equal(calls.length, 4);
});

test('uncertain commits reconcile by attachment ID and private key without a second write', async t => {
  const { replies, upload, remove, calls } = fixture(t);
  replies.push(() => grant, () => { throw { code: 'ECONNRESET' }; },
    values => ({ ...saved, id: values[1] }));
  const result = await upload();
  const key = calls[1][1][3];
  assert.deepEqual(calls[2], ['SELECT tv.attachment_details($1::uuid, $2::uuid, $3::text) AS result',
    [actor, calls[1][1][2], key]]);
  assert.deepEqual(result, { ...saved, id: calls[1][1][2] });
  assert.equal(remove.mock.callCount(), 0);
  assert.equal(calls.length, 3);
});

test('malformed replies, collisions and timeouts never justify deletion', async t => {
  const { replies, upload, storage, remove, calls } = fixture(t);
  for (const failure of [
    () => ({ ...saved, storageKey: id }),
    () => { throw { code: '23505' }; },
    () => { throw { code: '57014' }; },
  ]) {
    replies.push(() => grant, failure, () => { throw { code: 'TV404' }; });
    await assert.rejects(upload(), { message: 'Evidence reconciliation pending' });
    assert.equal(await storage.exists(String(calls.at(-1)?.[1][2])), true);
  }
  replies.push(() => grant, () => null, values => ({ ...saved, id: values[1], fileSize: '4' }));
  await assert.rejects(upload(), /reconciliation pending/);
  assert.equal(remove.mock.callCount(), 0);
  assert.equal(calls.length, 12);
});

test('metadata queries bind IDs and reject wrong resources, private fields and bad pages', async t => {
  const { replies, service, calls, open } = fixture(t);
  const page = { attachments: [saved], nextCursor: cursor };
  replies.push(() => saved, () => page, () => ({ attachments: [], nextCursor: null }));
  assert.deepEqual(await service.getAttachmentDetails(actor, id), saved);
  assert.deepEqual(await service.getAttachments(actor, reportId, { limit: 1 }), page);
  await service.getAttachments(actor, reportId, { limit: 1, cursor });
  assert.deepEqual(calls[0][1], [actor, id, null]);
  assert.deepEqual(calls[2], ['SELECT tv.attachments_for($1::uuid, $2::uuid, $3::integer, $4::text) AS result',
    [actor, reportId, 1, cursor]]);
  for (const result of [{ ...saved, id: actor }, { ...saved, storageKey: id }]) {
    replies.push(() => result);
    await assert.rejects(service.getAttachmentDetails(actor, id));
  }
  for (const attachments of [[{ ...saved, reportId: actor }], [{ ...saved, storageKey: id }],
    [saved, { ...saved, createdAt: createdAt.replace('456', '455') }], [saved, { ...saved, id: actor }]]) {
    replies.push(() => ({ attachments, nextCursor: null }));
    await assert.rejects(service.getAttachments(actor, reportId, { limit: 2 }));
  }
  replies.push(() => page, () => ({ ...page, nextCursor: createdAt + '~' + actor }));
  await assert.rejects(service.getAttachments(actor, reportId, { limit: 1, cursor }));
  await assert.rejects(service.getAttachments(actor, reportId, { limit: 1 }));
  assert.equal(open.mock.callCount(), 0);
});

test('downloads authorize before open and never expose private keys or provider errors', async t => {
  const { service, storage, replies, calls, open } = fixture(t);
  const key = await storage.save(Readable.from('abc'));
  const access = { attachment: saved, storageKey: key };
  replies.push(() => {
    assert.equal(open.mock.callCount(), 0);
    return access;
  });
  const download = await service.downloadEvidence(actor, id);
  assert.deepEqual(calls[0], ['SELECT tv.evidence_download($1::uuid, $2::uuid) AS result', [actor, id]]);
  assert.deepEqual(Object.keys(download).sort(), ['attachment', 'stream']);
  assert.deepEqual(download.attachment, saved);
  assert.equal((await buffer(download.stream)).toString(), 'abc');
  replies.push(() => access, () => access);
  open.mock.mockImplementation(async () => { throw new Error(key); });
  await assert.rejects(service.downloadEvidence(actor, id), { message: 'Unable to download evidence' });
  open.mock.mockImplementation(async () => Readable.from((async function* () {
    yield Buffer.from('a');
    throw new Error(key);
  })()));
  const failed = await service.downloadEvidence(actor, id);
  await assert.rejects(buffer(failed.stream), { message: 'Evidence stream failed' });
});

test('private storage generates separate UUIDv4 keys and streams independent binary copies', async () => {
  const storage = createEvidenceStorage(new MemoryEvidenceStorage());
  const bytes = Buffer.from([0, 255, 42, 128]);
  const source = Buffer.from(bytes);
  const key = await storage.save(Readable.from([source.subarray(0, 2), source.subarray(2)]));
  const second = await storage.save(Readable.from(bytes));
  assert.match(key, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.notEqual(key, second);
  source.fill(0);
  const stream = await storage.open(key);
  assert.ok(stream instanceof Readable);
  for await (const chunk of stream) chunk.fill(0);
  assert.deepEqual(await buffer(await storage.open(key)), bytes);
  assert.equal(await storage.exists(second), true);
});

test('unsafe keys fail before reaching any adapter operation', async t => {
  const adapter = new MemoryEvidenceStorage();
  const open = t.mock.method(adapter, 'open');
  const remove = t.mock.method(adapter, 'deleteIfPresent');
  const exists = t.mock.method(adapter, 'exists');
  const storage = createEvidenceStorage(adapter);
  for (const key of ['', '../' + id, 'a\\' + id, id + '.jpg', id + '\0', id + '\n',
    ' ' + id, 'https://example.org/' + id, id.replace('-4222-', '-1222-'),
    'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA']) {
    await assert.rejects(storage.open(key), /Invalid evidence storage key/);
    await assert.rejects(storage.exists(key), /Invalid evidence storage key/);
    await assert.rejects(storage.delete(key), /Invalid evidence storage key/);
  }
  assert.equal(open.mock.callCount() + remove.mock.callCount() + exists.mock.callCount(), 0);
});

test('deleting twice or deleting an absent object is safe and isolated', async () => {
  const storage = createEvidenceStorage(new MemoryEvidenceStorage());
  const key = await storage.save(Readable.from('first'));
  const other = await storage.save(Readable.from('second'));
  await storage.delete(randomUUID());
  await storage.delete(key);
  await storage.delete(key);
  assert.equal(await storage.exists(key), false);
  await assert.rejects(storage.open(key), /not found/);
  assert.equal((await buffer(await storage.open(other))).toString(), 'second');
});

test('exclusive saves reject collisions before, during and after deletion', async () => {
  const adapter = new MemoryEvidenceStorage();
  const source = new PassThrough();
  const pending = adapter.createExclusive(id, source);
  source.write('first');
  assert.equal(await adapter.exists(id), false);
  await assert.rejects(adapter.open(id), /not found/);
  await assert.rejects(adapter.createExclusive(id, Readable.from('racing')), /reserved/);
  await assert.rejects(adapter.deleteIfPresent(id), /in progress/);
  source.end();
  await pending;
  await assert.rejects(adapter.createExclusive(id, Readable.from('replacement')), /reserved/);
  assert.equal((await buffer(await adapter.open(id))).toString(), 'first');
  await adapter.deleteIfPresent(id);
  await assert.rejects(adapter.createExclusive(id, Readable.from('reused')), /reserved/);
});

test('a failed stream never publishes partial evidence', async t => {
  const adapter = new MemoryEvidenceStorage();
  const create = t.mock.method(adapter, 'createExclusive');
  const storage = createEvidenceStorage(adapter);
  const source = Readable.from((async function* () {
    yield Buffer.from('partial');
    throw new Error('Stream interrupted');
  })());
  await assert.rejects(storage.save(source), /Stream interrupted/);
  const [key] = create.mock.calls[0].arguments;
  assert.equal(source.destroyed, true);
  assert.equal(await storage.exists(key), false);
  await assert.rejects(storage.open(key), /not found/);
});

test('deletion propagates provider errors and requires confirmed absence', async t => {
  const adapter = new MemoryEvidenceStorage();
  const storage = createEvidenceStorage(adapter);
  const key = await storage.save(Readable.from('original'));
  const remove = t.mock.method(adapter, 'deleteIfPresent', async () => {});
  await assert.rejects(storage.delete(key), /not confirmed/);
  remove.mock.mockImplementation(async () => { throw new Error('Access denied'); });
  await assert.rejects(storage.delete(key), /Access denied/);
  assert.equal(await storage.exists(key), true);
  remove.mock.restore();
  const exists = t.mock.method(adapter, 'exists', async () => { throw new Error('Unavailable'); });
  await assert.rejects(storage.delete(key), /Unavailable/);
  exists.mock.restore();
  await storage.delete(key);
  assert.equal(await storage.exists(key), false);
});

test('report and attachment paths each require the correct UUID', () => {
  reportParamsSchema.parse({ reportId });
  attachmentParamsSchema.parse({ attachmentId: id });
  for (const value of [undefined, null, 'bad', id + '\0', [id], 1]) {
    assert.equal(reportParamsSchema.safeParse({ reportId: value }).success, false);
    assert.equal(attachmentParamsSchema.safeParse({ attachmentId: value }).success, false);
  }
  assert.equal(reportParamsSchema.safeParse({ attachmentId: id }).success, false);
});

test('display names support Unicode, trimming, uppercase extensions and 255 characters', () => {
  for (const name of ['دليل ١.JPG', 'Photo (1).jpeg', 'a'.repeat(251) + '.jpg']) {
    const result = evidenceUploadSchema.parse({ ...image, fileName: ' ' + name + ' ' });
    assert.equal(result.fileName, name);
  }
});

test('unsafe filenames, path components, hidden and double extensions are rejected', () => {
  for (const fileName of [
    '', ' ', '.jpg', 'file', '../photo.jpg', '..\\photo.jpg', '/tmp/file.jpg',
    'C:\\photo.jpg', 'a:b.jpg', 'file.exe.jpg', 'photo.jpg.exe', 'pic .jpg',
    'photo\0.jpg', 'photo.jpg\r\n', 'p\u202Eic.jpg', 'photo%2Fpic.jpg',
    'CON.jpg', 'lpt1.jpg', 'nul.jpg', 'a'.repeat(252) + '.jpg',
  ]) {
    assert.equal(evidenceUploadSchema.safeParse({ ...image, fileName }).success, false, fileName);
  }
});

test('each media type accepts its exact byte limit and rejects one byte over', () => {
  for (const [mimeType, fileName, limit] of [
    ['image/jpeg', 'pic.jpg', 5_000_000],
    ['image/png', 'pic.png', 5_000_000],
    ['image/webp', 'pic.webp', 5_000_000],
    ['video/mp4', 'clip.mp4', 25_000_000],
    ['video/webm', 'clip.webm', 25_000_000],
  ] as const) {
    const file = { mimeType, fileName, fileSize: String(limit) };
    assert.deepEqual(evidenceUploadSchema.parse(file), file);
    assert.equal(evidenceUploadSchema.safeParse({ ...file, fileSize: String(limit + 1) }).success, false);
  }
});

test('unsupported media types and mismatched extensions fail', () => {
  for (const mimeType of ['image/svg+xml', 'image/gif', 'text/html', 'image/png', 'video/mp4', 'image/jpeg\0']) {
    assert.equal(evidenceUploadSchema.safeParse({ ...image, mimeType }).success, false);
  }
  assert.equal(evidenceUploadSchema.safeParse({ ...image, fileName: 'pic.exe' }).success, false);
});

test('file size remains a positive exact decimal BIGINT string', () => {
  for (const size of ['1', '9007199254740993', '9223372036854775807']) {
    assert.equal(fileSizeSchema.parse(size), size);
  }
  for (const fileSize of ['0', '01', '-1', '1.5', '1e2', '+1', ' 1', '1\0', '',
    '9223372036854775808', '99999999999999999999', 1, 1n, true, null, undefined]) {
    assert.equal(fileSizeSchema.safeParse(fileSize).success, false);
    assert.equal(evidenceUploadSchema.safeParse({ ...image, fileSize }).success, false);
  }
});

test('unknown, identity, storage and retention fields fail at every public boundary', () => {
  for (const key of ['actorId', 'reporterId', 'userId', 'role', 'storageKey', 'storage_key',
    'deleteAfter', 'deletedAt', 'delete_after', 'deleted_at', 'extra']) {
    const extra = { [key]: id };
    assert.equal(evidenceUploadSchema.safeParse({ ...image, ...extra }).success, false);
    assert.equal(attachmentSchema.safeParse({ ...attachment, ...extra }).success, false);
    assert.equal(reportParamsSchema.safeParse({ reportId, ...extra }).success, false);
    assert.equal(attachmentParamsSchema.safeParse({ attachmentId: id, ...extra }).success, false);
    assert.equal(evidencePaginationSchema.safeParse(extra).success, false);
  }
  assert.equal(evidenceUploadSchema.safeParse(attachment).success, false);
});

test('public attachment responses require valid IDs, timestamps and bounded metadata', () => {
  assert.deepEqual(attachmentSchema.parse(attachment), attachment);
  for (const change of [{ id: 'bad' }, { reportId: null }, { createdAt: 'today' },
    { fileSize: '5000001' }, { fileSize: 42 }, { fileName: 'photo.mp4' }]) {
    assert.equal(attachmentSchema.safeParse({ ...attachment, ...change }).success, false);
  }
});

test('pagination preserves microseconds and accepts integer limits from 1 to 50', () => {
  assert.deepEqual(evidencePaginationSchema.parse({}), { limit: 20 });
  for (const limit of [1, 50, '1', '50']) {
    assert.deepEqual(evidencePaginationSchema.parse({ limit, cursor }), { limit: Number(limit), cursor });
  }
  for (const limit of [0, '51', 51, '1.5', '1e1', true, null, ['1']]) {
    assert.equal(evidencePaginationSchema.safeParse({ limit }).success, false);
  }
  for (const invalid of [null, '', id, cursor + ' ', cursor.replace('~', ':'),
    cursor.replace('123456', '123'), cursor.replace('12-21', '02-30'), cursor.slice(0, -1) + 'x']) {
    assert.equal(evidencePaginationSchema.safeParse({ cursor: invalid }).success, false);
  }
});

const boundary = 'test-upload';
const headers = { 'Content-Type': 'multipart/form-data; boundary=' + boundary };
const jpeg = Buffer.from('ffd8ffe000104a4649460001', 'hex');
const endPart = Buffer.from('--test-upload--\r\n');

function part(data: Buffer = jpeg, name = 'photo.jpg', type = 'image/jpeg', field = 'file') {
  return Buffer.concat([
    Buffer.from('--test-upload\r\nContent-Disposition: form-data; name="' + field +
      '"; filename="' + name + '"\r\nContent-Type: ' + type + '\r\n\r\n'),
    data, Buffer.from('\r\n'),
  ]);
}

async function waitUntil(condition: () => Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await condition()) return;
    await delay(20);
  }
  assert.fail('Unexpected temporary storage state');
}

async function uploadServer(t: TestContext, options: Partial<Omit<UploadOptions, 'tempRoot'>> = {}) {
  const mock = fixture(t);
  const root = await mkdtemp(join(tmpdir(), 'evidence-test-'));
  const state = { authenticated: true, identity: { id: actor, role: 'USER' } as EvidenceIdentity | null };
  const identity = () => state.identity;
  const app = express();
  const controller = createEvidenceController(mock.service, identity);
  const upload = createEvidenceUpload(mock.service, identity, {
    tempRoot: root, scanner: { async scan() { return 'clean'; } }, ...options,
  });
  app.use('/api', createEvidenceRouter(controller, (_req, res, next) => {
    if (!state.authenticated) return res.sendStatus(401);
    next();
  }, upload));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const api = 'http://127.0.0.1:' + address.port + '/api';
  const url = api + '/reports/' + reportId + '/attachments';
  const details = api + '/attachments/' + id;
  const empty = () => waitUntil(async () => (await readdir(root)).length === 0);
  async function send(status: number, ...parts: Buffer[]) {
    const response = await fetch(url, {
      method: 'POST', headers, body: Buffer.concat(parts),
    });
    const text = await response.text();
    assert.equal(response.status, status, text);
    assert.ok(!text.includes(root) && !text.includes('timeverse-evidence-'));
    await empty();
    return JSON.parse(text);
  }
  return { ...mock, root, state, send, empty, url, details };
}

test('HTTP authentication blocks all evidence routes before authorization or storage', async t => {
  const { state, url, details, calls, save, open, empty } = await uploadServer(t);
  state.authenticated = false;
  for (const path of [url, details, details + '/download']) {
    assert.equal((await fetch(path)).status, 401);
  }
  assert.equal((await fetch(url, { method: 'POST' })).status, 401);
  assert.equal(calls.length, 0);
  assert.equal(save.mock.callCount(), 0);
  assert.equal(open.mock.callCount(), 0);
  await empty();
});

test('HTTP upload checks report access before parsing multipart headers', async t => {
  const { url, replies, calls, save, empty } = await uploadServer(t);
  const malformed = { method: 'POST', headers: { 'Content-Type': 'multipart/form-data' }, body: 'bad' };
  replies.push(() => { throw Object.assign(new Error('private'), { code: 'TV403' }); }, () => grant);
  const denied = await fetch(url, malformed);
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: 'Access denied' });
  assert.deepEqual(calls[0][1], [actor, reportId]);
  assert.equal((await fetch(url, malformed)).status, 400);
  assert.equal(save.mock.callCount(), 0);
  await empty();
});

test('HTTP list, details and private download use the correct resources', async t => {
  const { url, details, storage, replies, calls } = await uploadServer(t);
  const key = await storage.save(Readable.from('abc'));
  const page = { attachments: [saved], nextCursor: null };
  replies.push(() => page, () => saved, () => ({ attachment: saved, storageKey: key }));
  assert.deepEqual(await (await fetch(url + '?limit=7')).json(), page);
  assert.deepEqual(await (await fetch(details)).json(), saved);
  const download = await fetch(details + '/download');
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('cache-control'), 'private, no-store');
  assert.match(download.headers.get('content-disposition') ?? '', /^attachment;/);
  assert.equal(await download.text(), 'abc');
  assert.deepEqual(calls.map(call => call[1]), [[actor, reportId, 7, null], [actor, id, null], [actor, id]]);
});

test('HTTP invalid input and failed download authorization never open storage', async t => {
  const { url, details, replies, calls, open } = await uploadServer(t);
  assert.equal((await fetch(url + '?cursor=bad')).status, 400);
  assert.equal((await fetch(details.replace(id, 'bad'))).status, 400);
  assert.equal(calls.length, 0);
  replies.push(
    () => { throw Object.assign(new Error('private'), { code: 'TV404' }); },
    () => { throw new Error('private'); },
  );
  for (const status of [404, 500]) {
    const response = await fetch(details + '/download');
    assert.equal(response.status, status);
    assert.equal(response.headers.has('content-disposition'), false);
    assert.doesNotMatch(await response.text(), /private/);
  }
  assert.equal(open.mock.callCount(), 0);
});

test('multipart checks all five signatures, measures bytes and hands off to the controller', async t => {
  const { replies, send, save } = await uploadServer(t);
  const cases: [string, string, Buffer][] = [
    ['photo.jpg', 'image/jpeg', jpeg],
    ['photo.png', 'image/png', Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex')],
    ['photo.webp', 'image/webp', Buffer.from('524946460c00000057454250565038200400000000000000', 'hex')],
    ['clip.mp4', 'video/mp4', Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex')],
    ['clip.webm', 'video/webm', Buffer.from('1a45dfa3874282847765626d', 'hex')],
  ];
  for (const [name, mime, bytes] of cases) {
    replies.push(() => grant, () => grant, args => ({
      ...saved, id: args[2], fileName: name, mimeType: mime, fileSize: String(bytes.length),
    }));
    const result = await send(201, part(bytes, name, mime), endPart);
    assert.equal(result.fileSize, String(bytes.length));
    assert.equal(result.mimeType, mime);
    assert.ok(!('storageKey' in result));
  }
  assert.equal(save.mock.callCount(), cases.length);
});

test('multipart requires authorization before parsing and again before saving', async t => {
  const { state, replies, calls, send, save } = await uploadServer(t);
  state.identity = null;
  await send(401, part(), endPart);
  assert.equal(calls.length, 0);
  state.identity = { id: actor, role: 'USER' };
  const denied = () => { throw Object.assign(new Error('private'), { code: 'TV403' }); };
  replies.push(denied, () => grant, denied);
  await send(403, part(Buffer.from('fake')), endPart);
  await send(403, part(), endPart);
  assert.equal(save.mock.callCount(), 0);
});

test('multipart rejects unknown fields, extra files, unsafe names, spoofing and broken bodies', async t => {
  const { replies, send, save } = await uploadServer(t);
  const field = Buffer.from('--test-upload\r\nContent-Disposition: form-data; name="actorId"\r\n\r\nforged\r\n');
  const cases: [number, ...Buffer[]][] = [
    [400, field, part(), endPart], [400, part(), field, endPart],
    [400, part(), part(), endPart], [400, part(jpeg, 'a.jpg', 'image/jpeg', 'key'), endPart],
    [400, part(jpeg, '../bad.jpg'), endPart], [400, part(jpeg, 'a.png'), endPart],
    [400, part(Buffer.alloc(0)), endPart], [400, part()], [400, endPart],
    [415, part(Buffer.from('fake')), endPart], [415, part(jpeg, 'a.png', 'image/png'), endPart],
    [400, part(jpeg, 'a.gif', 'image/gif'), endPart],
  ];
  for (const [status, ...body] of cases) {
    replies.push(() => grant);
    await send(status, ...body);
  }
  assert.equal(save.mock.callCount(), 0);
});

test('multipart enforces exact decimal image and video limits while streaming', async t => {
  const { replies, send } = await uploadServer(t);
  for (const [name, mime, limit, signature] of [
    ['a.jpg', 'image/jpeg', 5_000_000, jpeg],
    ['a.webm', 'video/webm', 25_000_000, Buffer.from('1a45dfa3874282847765626d', 'hex')],
  ] as const) {
    const bytes = Buffer.alloc(limit + 1);
    signature.copy(bytes);
    replies.push(() => grant, () => grant, args => ({
      ...saved, id: args[2], fileName: name, mimeType: mime, fileSize: String(limit),
    }), () => grant);
    await send(201, part(bytes.subarray(0, limit), name, mime), endPart);
    await send(413, part(bytes, name, mime), endPart);
  }
});

test('chunked multipart cannot bypass the whole request limit with a long preamble', async t => {
  const { url, replies, empty, save } = await uploadServer(t);
  replies.push(() => grant);
  const req = httpRequest(url, { method: 'POST', headers });
  const response = once(req, 'response');
  const chunk = Buffer.alloc(1_000_000);
  for (let i = 0; i < 25; i++) {
    if (!req.write(chunk)) await once(req, 'drain');
  }
  req.end(Buffer.alloc(65537));
  const [res] = await response;
  res.resume();
  assert.equal(res.statusCode, 413);
  await empty();
  assert.equal(save.mock.callCount(), 0);
});

test('disconnect during chunked upload removes temporary data without saving', async t => {
  const { url, root, replies, empty, save } = await uploadServer(t);
  replies.push(() => grant);
  const req = httpRequest(url, { method: 'POST', headers });
  req.on('error', () => {});
  req.write(part(Buffer.alloc(32768)));
  try {
    await waitUntil(async () => (await readdir(root, { recursive: true })).length > 1);
  } finally {
    req.destroy();
  }
  await empty();
  assert.equal(save.mock.callCount(), 0);
});

test('scan rejects infection, unavailable scanners and unknown verdicts before storage', async t => {
  let mode = 'infected';
  const { send, replies, save, calls } = await uploadServer(t, {
    scanner: { async scan() {
      if (mode === 'error') throw new Error('private scanner output');
      if (mode === 'infected') return 'infected';
      return undefined as never;
    } },
  });
  for (const failure of ['infected', 'error', 'unknown']) {
    mode = failure;
    replies.push(() => grant);
    const response = await send(mode === 'infected' ? 422 : 503, part(), endPart);
    assert.deepEqual(response, { error: 'Invalid evidence upload' });
  }
  assert.equal(save.mock.callCount(), 0);
  assert.equal(calls.length, 3);
});

test('invalid filenames stop an unfinished upload before scanning', async t => {
  let scanned = false;
  const { url, replies, empty } = await uploadServer(t, {
    scanner: { async scan() { scanned = true; return 'clean'; } },
  });
  replies.push(() => grant);
  const req = httpRequest(url, { method: 'POST', headers, signal: AbortSignal.timeout(5000) });
  const response = once(req, 'response');
  req.write(part(jpeg, '../bad.jpg'));
  const [res] = await response;
  res.resume();
  req.destroy();
  assert.equal(res.statusCode, 400);
  assert.equal(scanned, false);
  await empty();
});

test('upload attempts are limited by authenticated account before SQL', async t => {
  const { send, replies, calls } = await uploadServer(t, { maxPerMinute: 1 });
  replies.push(() => grant);
  await send(400, endPart);
  await send(429, part(), endPart);
  assert.equal(calls.length, 1);
});

test('active upload holds its slot and survives stale cleanup until disconnect', async t => {
  const { root, replies, url, empty, send } = await uploadServer(t, { maxConcurrent: 1 });
  replies.push(() => grant, () => grant);
  const req = httpRequest(url, { method: 'POST', headers });
  req.on('error', () => {});
  req.write(part(Buffer.alloc(32768)));
  try {
    await waitUntil(async () => (await readdir(root, { recursive: true })).length === 2);
    const directory = join(root, (await readdir(root))[0]);
    await utimes(directory, 1, 1);
    await sweepStaleUploads(root);
    assert.deepEqual(await readdir(directory), ['upload']);
    const blocked = await fetch(url, { method: 'POST' });
    assert.equal(blocked.status, 429);
  } finally {
    req.destroy();
  }
  await empty();
  await send(400, endPart);
});

test('scanner timeout cancels inspection and releases temporary files', async t => {
  let cancelled = false;
  const { send, replies, save } = await uploadServer(t, {
    timeoutMs: 300,
    scanner: { async scan(_path, signal) {
      await once(signal, 'abort');
      cancelled = true;
      throw new Error('scan stopped');
    } },
  });
  replies.push(() => grant);
  await send(408, part(), endPart);
  assert.equal(cancelled, true);
  assert.equal(save.mock.callCount(), 0);
});

test('stale cleanup only removes old dedicated uploads and empty directories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'sweep-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prefix = join(root, 'timeverse-evidence-');
  const stale = await mkdtemp(prefix);
  const recent = await mkdtemp(prefix);
  const unknown = await mkdtemp(prefix);
  const empty = await mkdtemp(prefix);
  const unrelated = await mkdtemp(join(root, 'other-'));
  for (const directory of [stale, recent, unknown, unrelated]) {
    const path = join(directory, 'upload');
    await writeFile(path, 'test');
    if (directory !== recent) await utimes(path, 1, 1);
  }
  await writeFile(join(unknown, 'extra'), 'keep');
  for (const directory of [stale, recent, unknown, empty, unrelated]) await utimes(directory, 1, 1);
  await assert.rejects(sweepStaleUploads(root, 0));
  await sweepStaleUploads(root);
  assert.deepEqual((await readdir(root)).map(name => join(root, name)).sort(), [recent, unknown, unrelated].sort());
  assert.deepEqual((await readdir(unknown)).sort(), ['extra', 'upload']);
});

test('download cancellation skips storage after SQL and destroys a late provider stream', async t => {
  const { service, replies, open } = fixture(t);
  const access = { attachment: saved, storageKey: randomUUID() };
  const first = new AbortController();
  replies.push(() => { first.abort(); return access; }, () => access);
  await assert.rejects(service.downloadEvidence(actor, id, first.signal), { name: 'AbortError' });
  assert.equal(open.mock.callCount(), 0);
  const second = new AbortController();
  const late = new PassThrough();
  open.mock.mockImplementation(async (_key, signal) => {
    assert.equal(signal, second.signal);
    second.abort();
    return late;
  });
  await assert.rejects(service.downloadEvidence(actor, id, second.signal), { name: 'AbortError' });
  assert.equal(late.destroyed, true);
});

test('provider SQL-like codes and resolver messages cannot forge an HTTP authorization error', async t => {
  const { open, replies, details } = await uploadServer(t);
  replies.push(() => ({ attachment: saved, storageKey: randomUUID() }));
  open.mock.mockImplementation(async () => {
    throw Object.assign(new Error('Evidence access denied'), { code: 'TV403' });
  });
  const response = await fetch(details + '/download');
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'Evidence request failed' });
  const controller = await controllerFixture(t);
  controller.state.identity = new Error('Evidence access denied');
  assert.equal((await controller.request('getAttachmentDetails')).status, 500);
});

test('UUID inputs normalize to lowercase while database UUIDs must be canonical', async t => {
  const lower = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const upper = lower.toUpperCase();
  assert.equal(attachmentParamsSchema.parse({ attachmentId: upper }).attachmentId, lower);
  assert.equal(evidencePaginationSchema.parse({ cursor: createdAt + '~' + upper }).cursor, createdAt + '~' + lower);
  assert.equal(attachmentSchema.safeParse({ ...saved, id: upper }).success, false);
  const { service, replies } = fixture(t);
  replies.push(() => ({ attachments: [{ ...saved, id: lower }], nextCursor: createdAt + '~' + upper }));
  await assert.rejects(service.getAttachments(actor, reportId, { limit: 1 }), { code: 'QUERY_FAILED' });
});

test('a stalled scanner cannot retain a timed-out slot or temporary file', async t => {
  const { send, replies, save } = await uploadServer(t, {
    maxConcurrent: 1, timeoutMs: 350,
    scanner: { scan: () => new Promise(() => {}) },
  });
  replies.push(() => grant, () => grant);
  await send(408, part(), endPart);
  await send(400, endPart);
  assert.equal(save.mock.callCount(), 0);
});

test('cancellation releases a pending download and discards a late result', { timeout: 3000 }, async t => {
  const { service, replies, open } = fixture(t);
  let notify!: () => void;
  let finish!: (source: Readable) => void;
  const started = new Promise<void>(resolve => { notify = resolve; });
  const pending = new Promise<Readable>(resolve => { finish = resolve; });
  const abort = new AbortController();
  replies.push(() => ({ attachment: saved, storageKey: randomUUID() }));
  open.mock.mockImplementation(() => { notify(); return pending; });
  const request = service.downloadEvidence(actor, id, abort.signal);
  await started;
  abort.abort();
  await assert.rejects(request, { name: 'AbortError' });
  const source = new PassThrough();
  finish(source);
  await waitUntil(async () => source.destroyed);
});
