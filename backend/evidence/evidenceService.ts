import { EvidenceError, untilAborted } from './evidenceError.ts';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { EvidenceStorage } from './evidenceStorage.ts';
import {
  attachmentSchema,
  attachmentPageSchema,
  resultUuid,
  evidencePaginationSchema,
  evidenceUploadSchema,
} from './evidenceValidation.ts';

const uuid = z.uuid().toLowerCase();
const privateKey = z.uuidv4().lowercase();
const authorization = z.strictObject({
  authorized: z.literal(true),
  reportId: resultUuid,
  reporterId: resultUuid,
});
const downloadSchema = z.strictObject({
  attachment: attachmentSchema,
  storageKey: privateKey,
});

export type Attachment = z.infer<typeof attachmentSchema>;
export type AttachmentPage = z.infer<typeof attachmentPageSchema>;
type Upload = z.infer<typeof evidenceUploadSchema>;
type Pagination = z.infer<typeof evidencePaginationSchema>;

// Only these explicit wrapper rejections prove the registration did not commit.
function rejection(error: unknown) {
  if (!error || typeof error !== 'object' || !('code' in error)) return;
  switch (error.code) {
    case 'TV403': return new EvidenceError('DENIED');
    case 'TV404': return new EvidenceError('NOT_FOUND');
    case 'TV409': return new EvidenceError('CONFLICT');
  }
}

function validPage(page: AttachmentPage, reportId: string, query: Pagination) {
  if (page.attachments.length > query.limit) return false;
  const seen = new Set<string>();
  let boundary = query.cursor?.toLowerCase();
  for (const file of page.attachments) {
    const id = file.id.toLowerCase();
    if (file.reportId !== reportId || seen.has(id)) return false;
    seen.add(id);
    const key = file.createdAt.toLowerCase() + '~' + id;
    if (boundary && key >= boundary) return false;
    boundary = key;
  }
  return page.nextCursor === null ||
    (page.attachments.length === query.limit && page.nextCursor.toLowerCase() === boundary);
}

// Reject short or oversized streams before the adapter publishes the object.
async function* checkedBytes(source: Readable, expected: string) {
  let count = 0n;
  const size = BigInt(expected);
  for await (const chunk of source) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    if (!(bytes instanceof Uint8Array)) throw new Error('Expected binary evidence');
    count += BigInt(bytes.byteLength);
    if (count > size) throw new Error('Unexpected evidence size');
    yield bytes;
  }
  if (count !== size) throw new Error('Unexpected evidence size');
}

// Do not return a provider stream that may carry a private path or key in its errors.
function downloadStream(source: Readable, size: string, signal?: AbortSignal) {
  async function* read() {
    try {
      yield* checkedBytes(source, size);
    } catch {
      throw new Error('Evidence stream failed');
    }
  }
  const stream = Readable.from(read(), { objectMode: false });
  // Interrupt a pending provider read even if the generator is waiting for bytes.
  const cancel = () => source.destroy();
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  stream.once('close', () => {
    signal?.removeEventListener('abort', cancel);
    source.destroy();
  });
  return stream;
}

export class EvidenceService {
  private readonly pool: Pick<Pool, 'query'>;
  private readonly storage: EvidenceStorage;

  constructor(pool: Pick<Pool, 'query'>, storage: EvidenceStorage) {
    this.pool = pool;
    this.storage = storage;
  }

  private async queryOne<T>(schema: z.ZodType<T>, sql: string, values: (string | number | null)[]) {
    const { rows } = await this.pool.query<{ result: unknown }>(sql, values);
    if (rows.length !== 1) throw new Error('Unexpected evidence result');
    return schema.parse(rows[0].result);
  }

  async authorizeEvidenceUpload(actorId: string, reportId: string): Promise<void> {
    const actor = uuid.parse(actorId);
    const report = uuid.parse(reportId);
    try {
      await this.queryOne(
        authorization.refine(a => a.reportId === report && a.reporterId === actor),
        'SELECT tv.authorize_evidence_upload($1::uuid, $2::uuid) AS result',
        [actor, report],
      );
    } catch (error) {
      throw rejection(error) ?? new EvidenceError('QUERY_FAILED');
    }
  }

  async uploadEvidence(actorId: string, reportId: string, input: Upload, source: Readable): Promise<Attachment> {
    try {
      const actor = uuid.parse(actorId);
      const report = uuid.parse(reportId);
      const file = evidenceUploadSchema.parse(input);
      await this.authorizeEvidenceUpload(actor, report);
      const id = randomUUID();
      let key: string;
      try {
        const stream = Readable.from(checkedBytes(source, file.fileSize), { objectMode: false });
        key = privateKey.parse(await this.storage.save(stream));
      } catch {
        throw new EvidenceError('STORAGE_FAILED');
      }
      return await this.registerEvidence(actor, report, id, key, file);
    } finally {
      source.destroy();
    }
  }

  private async registerEvidence(actor: string, report: string, id: string, key: string, file: Upload) {
    const expected = attachmentSchema.refine(a => a.id === id && a.reportId === report
      && a.fileName === file.fileName && a.fileSize === file.fileSize && a.mimeType === file.mimeType);
    try {
      return await this.queryOne(
        expected,
        'SELECT tv.register_evidence($1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text, $7::bigint) AS result',
        [actor, report, id, key, file.fileName, file.mimeType, file.fileSize],
      );
    } catch (error) {
      const reason = rejection(error);
      if (reason) {
        try {
          await this.storage.delete(key);
        } catch {
          throw new EvidenceError('CLEANUP_PENDING');
        }
        throw reason;
      }
      // A lost or malformed reply can follow a commit. Never retry the write.
      try {
        return await this.queryOne(
          expected,
          'SELECT tv.attachment_details($1::uuid, $2::uuid, $3::text) AS result',
          [actor, id, key],
        );
      } catch {
        throw new EvidenceError('RECONCILIATION_PENDING');
      }
    }
  }

  async getAttachments(actorId: string, reportId: string, query: Pagination): Promise<AttachmentPage> {
    const actor = uuid.parse(actorId);
    const report = uuid.parse(reportId);
    const page = evidencePaginationSchema.parse(query);
    try {
      return await this.queryOne(
        attachmentPageSchema.refine(result => validPage(result, report, page)),
        'SELECT tv.attachments_for($1::uuid, $2::uuid, $3::integer, $4::text) AS result',
        [actor, report, page.limit, page.cursor ?? null],
      );
    } catch (error) {
      throw rejection(error) ?? new EvidenceError('QUERY_FAILED');
    }
  }

  async getAttachmentDetails(actorId: string, attachmentId: string): Promise<Attachment> {
    const actor = uuid.parse(actorId);
    const id = uuid.parse(attachmentId);
    try {
      return await this.queryOne(
        attachmentSchema.refine(a => a.id === id),
        'SELECT tv.attachment_details($1::uuid, $2::uuid, $3::text) AS result',
        [actor, id, null],
      );
    } catch (error) {
      throw rejection(error) ?? new EvidenceError('QUERY_FAILED');
    }
  }

  async downloadEvidence(actorId: string, attachmentId: string, signal?: AbortSignal) {
    const actor = uuid.parse(actorId);
    const id = uuid.parse(attachmentId);
    signal?.throwIfAborted();
    let grant;
    try {
      grant = await this.queryOne(
        downloadSchema.refine(d => d.attachment.id === id),
        'SELECT tv.evidence_download($1::uuid, $2::uuid) AS result',
        [actor, id],
      );
    } catch (error) {
      throw rejection(error) ?? new EvidenceError('QUERY_FAILED');
    }
    signal?.throwIfAborted();
    let opening: Promise<Readable> | undefined;
    try {
      opening = this.storage.open(grant.storageKey, signal);
      const source = await untilAborted(opening, signal);
      signal?.throwIfAborted();
      return { attachment: grant.attachment, stream: downloadStream(source, grant.attachment.fileSize, signal) };
    } catch {
      if (signal?.aborted) {
        void opening?.then(source => source.destroy(), () => {});
        signal.throwIfAborted();
      }
      throw new EvidenceError('DOWNLOAD_FAILED');
    }
  }
}
