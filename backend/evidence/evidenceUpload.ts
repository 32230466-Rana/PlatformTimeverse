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

const maxRequest = MAX_VIDEO_BYTES + 64 * 1024;
class UploadError extends Error {
  status: number;
  constructor(status = 400) {
    super('Invalid evidence upload');
    this.status = status;
  }
}

function multipart(req: Request) {
  if (!req.is('multipart/form-data')) throw new UploadError(415);
  if (Number(req.headers['content-length']) > maxRequest) throw new UploadError(413);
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
  let total = 0;
  const limit = new Transform({
    transform(chunk, _, done) {
      total += chunk.length;
      if (total > maxRequest) return done(new UploadError(413));
      done(null, chunk);
    },
  });

  let invalid = false;
  const reject = () => { invalid = true; };
  parser.on('fieldsLimit', reject).on('filesLimit', reject).on('partsLimit', reject);

  let writing: Promise<void> | undefined;
  let writeFailure: unknown;
  let fileName = '';
  let mimeType = '';
  let size = 0;
  const prefix = Buffer.alloc(8192);
  parser.on('file', (name, file, info) => {
    const header = fileHeaderSchema.safeParse({ fileName: info.filename, mimeType: info.mimeType });
    if (name !== 'file' || !['binary', '7bit', '8bit'].includes(info.encoding) || !header.success) {
      invalid = true;
      file.on('error', reject).resume();
      queueMicrotask(() => limit.destroy(new UploadError()));
      return;
    }
    fileName = header.data.fileName;
    mimeType = header.data.mimeType;
    const maximum = mimeType.startsWith('image/') ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
    const measure = new Transform({
      transform(chunk: Buffer, _, done) {
        if (size + chunk.length > maximum) return done(new UploadError(413));
        if (size < prefix.length) chunk.copy(prefix, size);
        size += chunk.length;
        done(null, chunk);
      },
    });
    const output = createWriteStream(path, { flags: 'wx', mode: 0o600 });
    writing = pipeline(file, measure, output, { signal }).catch(error => {
      writeFailure = error;
      parser.destroy(error);
      limit.destroy(error);
    });
  });

  // Keep the HTTP socket outside pipeline so invalid bodies can receive a safe error.
  const parsing = pipeline(limit, parser, { signal });
  req.pipe(limit);
  let parseFailure: unknown;
  try {
    await parsing;
  } catch (error) {
    parseFailure = error;
  } finally {
    req.unpipe(limit);
    await writing;
  }
  if (parseFailure instanceof UploadError) throw parseFailure;
  if (writeFailure instanceof UploadError) throw writeFailure;
  if (writeFailure instanceof Error && 'code' in writeFailure) throw writeFailure;
  if (writeFailure) throw new UploadError();
  if (parseFailure || invalid || !writing || !size) throw new UploadError();

  const detected = await fileTypeFromBuffer(prefix.subarray(0, size)).catch(() => undefined);
  if (detected?.mime !== mimeType) throw new UploadError(415);
  const metadata = evidenceUploadSchema.safeParse({ fileName, mimeType, fileSize: String(size) });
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
  let running = 0;
  let windowEnd = 0;
  const attempts = new Map<string, number>();

  return async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    const abort = new AbortController();
    const stop = () => abort.abort();
    req.once('aborted', stop);
    res.once('close', stop);
    let directory: string | undefined;
    let timer: NodeJS.Timeout | undefined;
    let admitted = false;
    let handedOff = false;
    const release = () => {
      if (admitted) running--;
      admitted = false;
    };
    try {
      const identity = identitySchema.safeParse(await resolveIdentity(req));
      if (!identity.success) throw new UploadError(401);
      const input = reportRequest.safeParse({ params: req.params, query: req.query, body: req.body });
      if (!input.success) throw new UploadError();
      const actor = identity.data.id;
      if (Date.now() >= windowEnd) {
        attempts.clear();
        windowEnd = Date.now() + 60_000;
      }
      const count = attempts.get(actor) ?? 0;
      if (running >= maxConcurrent || count >= maxPerMinute) throw new UploadError(429);
      attempts.set(actor, count + 1);
      running++;
      admitted = true;
      timer = setTimeout(() => {
        stop();
        if (!res.destroyed && !res.headersSent) {
          res.set('Connection', 'close').status(408).json({ error: 'Upload timed out' });
        }
      }, timeoutMs);
      await untilAborted(service.authorizeEvidenceUpload(actor, input.data.params.reportId), abort.signal);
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
      if (verdict !== 'clean') throw new UploadError(verdict === 'infected' ? 422 : 503);
      const stream = (await open(path, 'r')).createReadStream();
      const owned = directory;
      stream.once('close', () => void cleanup(owned));
      directory = undefined;
      const discard = () => { stream.destroy(); };
      if (res.destroyed || abort.signal.aborted) return discard();
      handedOff = true;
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
      if (!handedOff) release();
      req.off('aborted', stop);
      res.off('close', stop);
    }
  };
}
