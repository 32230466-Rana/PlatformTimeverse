import { Router, type RequestHandler } from 'express';
import type { createEvidenceController } from './evidenceController.ts';

type EvidenceController = ReturnType<typeof createEvidenceController>;

export function createEvidenceRouter(
  controller: EvidenceController,
  requireAuth: RequestHandler,
  inspectUpload: RequestHandler,
) {
  const router = Router();

  router.post(
    '/reports/:reportId/attachments',
    requireAuth,
    inspectUpload,
    controller.uploadEvidence,
  );
  router.get('/reports/:reportId/attachments', requireAuth, controller.getAttachments);
  router.get('/attachments/:attachmentId', requireAuth, controller.getAttachmentDetails);
  router.get('/attachments/:attachmentId/download', requireAuth, controller.downloadEvidence);

  return router;
}
