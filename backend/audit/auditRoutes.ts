import { Router, type RequestHandler } from 'express';
import type { createAuditController } from './auditController.ts';

export function createAuditRouter(
  controller: ReturnType<typeof createAuditController>,
  requireAuth: RequestHandler,
  requireAdmin: RequestHandler,
) {
  const router = Router();

  router.get('/admin/audit-logs', requireAuth, requireAdmin, controller.getAuditLogs);
  router.get('/admin/audit-logs/:auditLogId', requireAuth, requireAdmin, controller.getAuditLogDetails);

  return router;
}
