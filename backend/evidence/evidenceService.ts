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
type Database = Pick<Pool, 'query'>;
type QueryValue = string | number | null;
type DatabaseRow = { result: unknown };

type Upload = z.infer<typeof evidenceUploadSchema>;
type Pagination = z.infer<typeof evidencePaginationSchema>;

// Only these explicit wrapper rejections prove the registration did not commit.
function getDatabaseRejection(error: unknown) {
  if (!error || typeof error !== 'object' || !('code' in error)) return;
  switch (error.code) {
    case 'TV403': return new EvidenceError('DENIED');
    case 'TV404': return new EvidenceError('NOT_FOUND');
    case 'TV409': return new EvidenceError('CONFLICT');
  }
}

function isValidPage(page: AttachmentPage, reportId: string, query: Pagination): boolean {
  const { attachments, nextCursor } = page;
  if (attachments.length > query.limit) return false;

  const seenIds = new Set<string>();
  let previousCursor = query.cursor?.toLowerCase();

  for (const attachment of attachments) {
    if (attachment.reportId !== reportId) return false;

    const attachmentId = attachment.id.toLowerCase();
    if (seenIds.has(attachmentId)) return false;
    seenIds.add(attachmentId);

    const currentCursor = attachment.createdAt.toLowerCase() + '~' + attachmentId;
    if (previousCursor && currentCursor >= previousCursor) return false;
    previousCursor = currentCursor;
  }

  if (nextCursor === null) return true;
  if (attachments.length !== query.limit) return false;
  return nextCursor.toLowerCase() === previousCursor;
}

// Reject short or oversized streams before the adapter publishes the object.
async function* checkedBytes(source: Readable, expectedSize: string) {
  let receivedBytes = 0n;
  const expectedBytes = BigInt(expectedSize);
  for await (const chunk of source) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    if (!(bytes instanceof Uint8Array)) throw new Error('Expected binary evidence');
    receivedBytes += BigInt(bytes.byteLength);
    if (receivedBytes > expectedBytes) throw new Error('Unexpected evidence size');
    yield bytes;
  }
  if (receivedBytes !== expectedBytes) throw new Error('Unexpected evidence size');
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
  private readonly pool: Database;
  private readonly storage: EvidenceStorage;

  constructor(pool: Database, storage: EvidenceStorage) {
    this.pool = pool;
    this.storage = storage;
  }

  private async queryOne<Result>(
    schema: z.ZodType<Result>,
    sql: string,
    values: QueryValue[],
  ): Promise<Result> {
    const { rows } = await this.pool.query<DatabaseRow>(sql, values);
    if (rows.length !== 1) throw new Error('Unexpected evidence result');
    const result = rows[0].result;
    return schema.parse(result);
  }

  async authorizeEvidenceUpload(actorId: string, reportId: string): Promise<void> {
    const normalizedActorId = uuid.parse(actorId);
    const requestedReportId = uuid.parse(reportId);
    try {
      await this.queryOne(
        authorization.refine(grant => {
          if (grant.reportId !== requestedReportId) return false;
          return grant.reporterId === normalizedActorId;
        }),
        'SELECT tv.authorize_evidence_upload($1::uuid, $2::uuid) AS result',
        [normalizedActorId, requestedReportId],
      );
    } catch (error) {
      throw getDatabaseRejection(error) ?? new EvidenceError('QUERY_FAILED');
    }
  }

  async uploadEvidence(actorId: string, reportId: string, input: Upload, source: Readable): Promise<Attachment> {
    try {
      const normalizedActorId = uuid.parse(actorId);
      const requestedReportId = uuid.parse(reportId);
      const metadata = evidenceUploadSchema.parse(input);
      await this.authorizeEvidenceUpload(normalizedActorId, requestedReportId);
      const attachmentId = randomUUID();
      let storageKey: string;
      try {
        const stream = Readable.from(checkedBytes(source, metadata.fileSize), { objectMode: false });
        storageKey = privateKey.parse(await this.storage.save(stream));
      } catch {
        throw new EvidenceError('STORAGE_FAILED');
      }
      return await this.registerEvidence(normalizedActorId, requestedReportId, attachmentId, storageKey, metadata);
    } finally {
      source.destroy();
    }
  }

  private async registerEvidence(
    normalizedActorId: string,
    requestedReportId: string,
    attachmentId: string,
    storageKey: string,
    metadata: Upload,
  ) {
    const expectedAttachment = attachmentSchema.refine(attachment => {
      if (attachment.id !== attachmentId) return false;
      if (attachment.reportId !== requestedReportId) return false;
      if (attachment.fileName !== metadata.fileName) return false;
      if (attachment.fileSize !== metadata.fileSize) return false;
      return attachment.mimeType === metadata.mimeType;
    });
    try {
      return await this.queryOne(
        expectedAttachment,
        'SELECT tv.register_evidence($1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text, $7::bigint) AS result',
        [
          normalizedActorId, requestedReportId, attachmentId, storageKey,
          metadata.fileName, metadata.mimeType, metadata.fileSize,
        ],
      );
    } catch (error) {
      const confirmedRejection = getDatabaseRejection(error);
      // Only an explicit rollback makes deletion safe.
      if (confirmedRejection) {
        try {
          await this.storage.delete(storageKey);
        } catch {
          throw new EvidenceError('CLEANUP_PENDING');
        }
        throw confirmedRejection;
      }
      // A lost or malformed reply can follow a commit. Never retry the write.
      try {
        return await this.queryOne(
          expectedAttachment,
          'SELECT tv.attachment_details($1::uuid, $2::uuid, $3::text) AS result',
          [normalizedActorId, attachmentId, storageKey],
        );
      } catch {
        throw new EvidenceError('RECONCILIATION_PENDING');
      }
    }
  }

  async getAttachments(actorId: string, reportId: string, query: Pagination): Promise<AttachmentPage> {
    const normalizedActorId = uuid.parse(actorId);
    const requestedReportId = uuid.parse(reportId);
    const page = evidencePaginationSchema.parse(query);
    try {
      return await this.queryOne(
        attachmentPageSchema.refine(result => isValidPage(result, requestedReportId, page)),
        'SELECT tv.attachments_for($1::uuid, $2::uuid, $3::integer, $4::text) AS result',
        [normalizedActorId, requestedReportId, page.limit, page.cursor ?? null],
      );
    } catch (error) {
      throw getDatabaseRejection(error) ?? new EvidenceError('QUERY_FAILED');
    }
  }

  async getAttachmentDetails(actorId: string, attachmentId: string): Promise<Attachment> {
    const normalizedActorId = uuid.parse(actorId);
    const id = uuid.parse(attachmentId);
    try {
      return await this.queryOne(
        attachmentSchema.refine(attachment => attachment.id === id),
        'SELECT tv.attachment_details($1::uuid, $2::uuid, $3::text) AS result',
        [normalizedActorId, id, null],
      );
    } catch (error) {
      throw getDatabaseRejection(error) ?? new EvidenceError('QUERY_FAILED');
    }
  }

  async downloadEvidence(actorId: string, attachmentId: string, signal?: AbortSignal) {
    const normalizedActorId = uuid.parse(actorId);
    const id = uuid.parse(attachmentId);
    signal?.throwIfAborted();
    let grant;
    try {
      grant = await this.queryOne(
        downloadSchema.refine(download => download.attachment.id === id),
        'SELECT tv.evidence_download($1::uuid, $2::uuid) AS result',
        [normalizedActorId, id],
      );
    } catch (error) {
      throw getDatabaseRejection(error) ?? new EvidenceError('QUERY_FAILED');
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
        // The provider may still return a stream after cancellation.
        void opening?.then(source => source.destroy(), () => {});
        signal.throwIfAborted();
      }
      throw new EvidenceError('DOWNLOAD_FAILED');
    }
  }
}
