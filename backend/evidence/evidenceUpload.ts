import { createWriteStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { cleanup, createTempUpload } from './evidenceTemp.ts';
import { untilAborted } from './evidenceError.ts';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import busboy from 'busboy';
import type { Request, RequestHandler } from 'express';
import { fileTypeFromBuffer } from 'file-type';
import {
  handleError, identitySchema, reportRequest, type ResolveEvidenceIdentity,
} from './evidenceController.ts';
import type { EvidenceService } from './evidenceService.ts';
import {
  fileHeaderSchema, evidenceUploadSchema, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES,
} from './evidenceValidation.ts';

const maxRequestBytes = MAX_VIDEO_BYTES + 64 * 1024;
class UploadError extends Error {
  status: number;
  constructor(status = 400) {
    super('Invalid evidence upload');
    this.status = status;
  }
}

function multipart(req: Request) {
  if (!req.is('multipart/form-data')) throw new UploadError(415);
  if (Number(req.headers['content-length']) > maxRequestBytes) throw new UploadError(413);
  try {
    return busboy({
      headers: req.headers, preservePath: true, defParamCharset: 'utf8',
      // Busboy emits partsLimit when it reaches the threshold.
      limits: { files: 1, fields: 0, parts: 2, fileSize: MAX_VIDEO_BYTES + 1 },
    });
  } catch {
    throw new UploadError();
  }
}

async function inspect(req: Request, parser: busboy.Busboy, path: string, signal: AbortSignal) {
  // Bound the entire body, including chunked preambles and trailing data.
  let requestBytes = 0;
  const requestLimiter = new Transform({
    transform(chunk, _, done) {
      requestBytes += chunk.length;
      if (requestBytes > maxRequestBytes) return done(new UploadError(413));
      done(null, chunk);
    },
  });

  let invalidMultipart = false;
  const reject = () => { invalidMultipart = true; };
  parser.on('fieldsLimit', reject).on('filesLimit', reject).on('partsLimit', reject);

  let writePromise: Promise<void> | undefined;
  let writeFailure: unknown;
  let fileName = '';
  let mimeType = '';
  let fileBytes = 0;
  const signatureBuffer = Buffer.alloc(8192);
  parser.on('file', (name, file, info) => {
    const header = fileHeaderSchema.safeParse({ fileName: info.filename, mimeType: info.mimeType });
    const isFileField = name === 'file';
    const supportedEncoding = ['binary', '7bit', '8bit'].includes(info.encoding);
    if (!isFileField || !supportedEncoding || !header.success) {
      invalidMultipart = true;
      file.on('error', reject).resume();
      queueMicrotask(() => requestLimiter.destroy(new UploadError()));
      return;
    }
    fileName = header.data.fileName;
    mimeType = header.data.mimeType;
    const maximumFileBytes = mimeType.startsWith('image/') ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
    const fileSizeLimiter = new Transform({
      transform(chunk: Buffer, _, done) {
        const nextSize = fileBytes + chunk.length;
        if (nextSize > maximumFileBytes) return done(new UploadError(413));
        if (fileBytes < signatureBuffer.length) chunk.copy(signatureBuffer, fileBytes);
        fileBytes = nextSize;
        done(null, chunk);
      },
    });
    const output = createWriteStream(path, { flags: 'wx', mode: 0o600 });
    writePromise = pipeline(file, fileSizeLimiter, output, { signal }).catch(error => {
      writeFailure = error;
      parser.destroy(error);
      requestLimiter.destroy(error);
    });
  });

  // Keep the HTTP socket outside pipeline so invalid bodies can receive a safe error.
  const parsePromise = pipeline(requestLimiter, parser, { signal });
  req.pipe(requestLimiter);
  let parseFailure: unknown;
  try {
    await parsePromise;
  } catch (error) {
    parseFailure = error;
  } finally {
    req.unpipe(requestLimiter);
    await writePromise;
  }
  if (parseFailure instanceof UploadError) throw parseFailure;
  if (writeFailure instanceof UploadError) throw writeFailure;
  if (writeFailure instanceof Error && 'code' in writeFailure) throw writeFailure;
  if (writeFailure) throw new UploadError();
  if (parseFailure || invalidMultipart) throw new UploadError();
  if (!writePromise || fileBytes === 0) throw new UploadError();

  const detected = await fileTypeFromBuffer(signatureBuffer.subarray(0, fileBytes)).catch(() => undefined);
  if (detected?.mime !== mimeType) throw new UploadError(415);
  const metadata = evidenceUploadSchema.safeParse({ fileName, mimeType, fileSize: String(fileBytes) });
  if (!metadata.success) throw new UploadError();
  return metadata.data;
}

export interface EvidenceScanner {
  scan(path: string, signal: AbortSignal): Promise<'clean' | 'infected'>;
}

export interface UploadOptions {
  tempRoot: string;
  scanner: EvidenceScanner;
  maxConcurrent?: number;
  maxPerMinute?: number;
  timeoutMs?: number;
}

// Mount after authentication and immediately before controller.uploadEvidence.
export function createEvidenceUpload(
  service: Pick<EvidenceService, 'authorizeEvidenceUpload'>,
  resolveIdentity: ResolveEvidenceIdentity,
  options: UploadOptions,
): RequestHandler {
  const { tempRoot, scanner, maxConcurrent = 4, maxPerMinute = 20, timeoutMs = 120_000 } = options;
  for (const value of [maxConcurrent, maxPerMinute, timeoutMs]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) {
      throw new Error('Invalid upload limit');
    }
  }
  let activeUploads = 0;
  let rateLimitWindowEnd = 0;
  const attemptsByActor = new Map<string, number>();

  return async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    const abort = new AbortController();
    const stop = () => abort.abort();
    req.once('aborted', stop);
    res.once('close', stop);
    let directory: string | undefined;
    let timer: NodeJS.Timeout | undefined;
    let slotAcquired = false;
    let passedToController = false;
    const release = () => {
      if (slotAcquired) activeUploads--;
      slotAcquired = false;
    };
    try {
      const identity = identitySchema.safeParse(await resolveIdentity(req));
      if (!identity.success) throw new UploadError(401);
      const input = reportRequest.safeParse({ params: req.params, query: req.query, body: req.body });
      if (!input.success) throw new UploadError();
      const actorId = identity.data.id;
      if (Date.now() >= rateLimitWindowEnd) {
        attemptsByActor.clear();
        rateLimitWindowEnd = Date.now() + 60_000;
      }
      const actorAttempts = attemptsByActor.get(actorId) ?? 0;
      if (activeUploads >= maxConcurrent) throw new UploadError(429);
      if (actorAttempts >= maxPerMinute) throw new UploadError(429);
      attemptsByActor.set(actorId, actorAttempts + 1);
      activeUploads++;
      slotAcquired = true;
      timer = setTimeout(() => {
        stop();
        if (!res.destroyed && !res.headersSent) {
          res.set('Connection', 'close').status(408).json({ error: 'Upload timed out' });
        }
      }, timeoutMs);
      await untilAborted(
        service.authorizeEvidenceUpload(actorId, input.data.params.reportId),
        abort.signal,
      );
      abort.signal.throwIfAborted();
      if (res.destroyed || req.aborted) return;
      const parser = multipart(req);
      directory = await createTempUpload(tempRoot);
      const path = join(directory, 'upload');
      const metadata = await inspect(req, parser, path, abort.signal);
      abort.signal.throwIfAborted();
      let verdict;
      try {
        verdict = await untilAborted(scanner.scan(path, abort.signal), abort.signal);
      } catch {
        throw new UploadError(503);
      }
      abort.signal.throwIfAborted();
      if (verdict === 'infected') throw new UploadError(422);
      if (verdict !== 'clean') throw new UploadError(503);
      const stream = (await open(path, 'r')).createReadStream();

      // The stream now owns temporary file cleanup.
      const uploadDirectory = directory;
      stream.once('close', () => void cleanup(uploadDirectory));
      directory = undefined;
      const discard = () => { stream.destroy(); };
      if (res.destroyed || abort.signal.aborted) return discard();
      passedToController = true;
      res.once('close', release);
      res.once('finish', release);
      res.once('close', discard);
      res.once('finish', discard);
      res.locals.evidenceUpload = { metadata, stream };
      next();
    } catch (error) {
      clearTimeout(timer);
      if (directory) await cleanup(directory);
      if (res.destroyed || abort.signal.aborted) return;
      if (!req.complete) res.set('Connection', 'close');
      if (error instanceof UploadError) {
        res.status(error.status).json({ error: error.message });
      } else {
        handleError(res, error);
      }
    } finally {
      clearTimeout(timer);
      if (!passedToController) release();
      req.off('aborted', stop);
      res.off('close', stop);
    }
  };
}
