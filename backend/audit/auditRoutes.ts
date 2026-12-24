import { Router, type RequestHandler } from 'express';
import type { createAuditController } from './auditController.ts';

type AuditController = ReturnType<typeof createAuditController>;

export function createAuditRouter(
  controller: AuditController,
  requireAuth: RequestHandler,
  requireAdmin: RequestHandler,
) {
  const router = Router();

  router.get(
    '/admin/audit-logs',
    requireAuth,
    requireAdmin,
    controller.getAuditLogs,
  );
  router.get(
    '/admin/audit-logs/:auditLogId',
    requireAuth,
    requireAdmin,
    controller.getAuditLogDetails,
  );

  return router;
}
