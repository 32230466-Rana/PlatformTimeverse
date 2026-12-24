import { EvidenceError } from './evidenceError.ts';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { EvidenceService } from './evidenceService.ts';
import {
  attachmentParamsSchema,
  attachmentSchema,
  attachmentPageSchema,
  evidencePaginationSchema,
  evidenceUploadSchema,
  reportParamsSchema,
} from './evidenceValidation.ts';

export const identitySchema = z.object({ id: z.uuid().toLowerCase(), role: z.enum(['USER', 'ADMIN']) });
export type EvidenceIdentity = z.infer<typeof identitySchema>;
type SessionIdentity = EvidenceIdentity | null;
export type ResolveEvidenceIdentity = (req: Request) =>
  SessionIdentity | Promise<SessionIdentity>;

type EvidenceServiceMethods = Pick<EvidenceService,
  'uploadEvidence' | 'getAttachments' | 'getAttachmentDetails' | 'downloadEvidence'
>;
type EvidenceAction<Input> = (actorId: string, input: Input, res: Response) => Promise<unknown>;

const emptyObjectSchema = z.strictObject({});
const request = z.object({
  params: attachmentParamsSchema,
  query: emptyObjectSchema,
  body: emptyObjectSchema.optional(),
});
export const reportRequest = request.extend({ params: reportParamsSchema });

// Only trusted upload middleware may populate res.locals.evidenceUpload after inspection.
const inspectedUpload = z.strictObject({
  metadata: evidenceUploadSchema,
  stream: z.instanceof(Readable),
});

export function handleError(res: Response, error: unknown) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const failure = { error: 'Evidence request failed' };
  if (!(error instanceof EvidenceError)) {
    return res.status(500).json(failure);
  }

  const code = error.code;
  if (code === 'DENIED') {
    return res.status(403).json({ error: 'Access denied' });
  }
  if (code === 'NOT_FOUND') {
    return res.status(404).json({ error: 'Evidence not found' });
  }
  if (code === 'CONFLICT') {
    return res.status(409).json({ error: 'Report closed or attachment limit reached' });
  }
  if (code === 'RECONCILIATION_PENDING' || code === 'CLEANUP_PENDING') {
    return res.status(500).json({ error: 'Upload outcome uncertain. Check attachments before retrying.' });
  }
  return res.status(500).json(failure);
}

async function sendDownload(res: Response, service: EvidenceServiceMethods, actorId: string, attachmentId: string) {
  const abort = new AbortController();
  let stream: Readable | undefined;
  const stop = () => {
    abort.abort();
    stream?.destroy();
  };
  res.once('close', stop);
  try {
    if (res.destroyed) return;
    const download = await service.downloadEvidence(actorId, attachmentId, abort.signal);
    stream = download.stream;
    if (abort.signal.aborted) return;
    const file = attachmentSchema.parse(download.attachment);
    if (file.id !== attachmentId.toLowerCase()) throw new Error('Unexpected attachment');

    // Delay file headers until the first bytes so an early failure can return JSON.
    let started = false;
    for await (const chunk of stream) {
      if (res.destroyed) return;
      if (!started) {
        res.attachment(file.fileName);
        res.set('Content-Type', file.mimeType);
        res.set('Content-Length', file.fileSize);
        started = true;
      }
      const canContinue = res.write(chunk);
      if (!canContinue) {
        await once(res, 'drain', { signal: abort.signal });
      }
    }
    if (res.destroyed) return;
    if (!started) throw new Error('Empty evidence stream');
    res.end();
  } finally {
    res.off('close', stop);
    stream?.destroy();
  }
}

export function createEvidenceController(service: EvidenceServiceMethods, resolveIdentity: ResolveEvidenceIdentity) {
  function authenticated<Input>(
    schema: z.ZodType<Input>,
    action: EvidenceAction<Input>,
  ) {
    return async (req: Request, res: Response) => {
      res.set('Cache-Control', 'private, no-store');
      res.set('X-Content-Type-Options', 'nosniff');
      try {
        const session = await resolveIdentity(req);
        const identity = identitySchema.safeParse(session);
        if (!identity.success) return res.status(401).json({ error: 'Authentication required' });
        const input = schema.safeParse({
          params: req.params,
          query: req.query,
          body: req.body,
        });
        if (!input.success) return res.status(400).json({ error: 'Invalid evidence request' });
        return await action(identity.data.id, input.data, res);
      } catch (error) {
        return handleError(res, error);
      } finally {
        const source = res.locals.evidenceUpload?.stream;
        if (source instanceof Readable) source.destroy();
      }
    };
  }

  return {
    uploadEvidence: authenticated(reportRequest, async (actorId, { params }, res) => {
      const upload = inspectedUpload.safeParse(res.locals.evidenceUpload);
      if (!upload.success) return res.status(400).json({ error: 'Invalid evidence upload' });
      const { metadata, stream } = upload.data;
      const file = await service.uploadEvidence(actorId, params.reportId, metadata, stream);
      return res.status(201).json(attachmentSchema.parse(file));
    }),

    getAttachments: authenticated(reportRequest.extend({ query: evidencePaginationSchema }),
      async (actorId, { params, query }, res) => {
        const page = await service.getAttachments(actorId, params.reportId, query);
        return res.status(200).json(attachmentPageSchema.parse(page));
      }),

    getAttachmentDetails: authenticated(request, async (actorId, { params }, res) => {
      const file = await service.getAttachmentDetails(actorId, params.attachmentId);
      return res.status(200).json(attachmentSchema.parse(file));
    }),

    downloadEvidence: authenticated(request, async (actorId, { params }, res) => {
      await sendDownload(res, service, actorId, params.attachmentId);
    }),
  };
}
