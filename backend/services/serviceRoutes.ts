import { Router } from 'express';

import {
    getServices,
    getService,
    createService,
    updateService,
    updateServiceStatus
} from './serviceController.ts';

import { authenticateToken } from '../middleware/authMiddleware.ts';

const router = Router();

// Public routes
router.get('/services', getServices);
router.get('/services/:id', getService);

// Authenticated routes
router.post('/services', authenticateToken, createService);
router.patch('/services/:id/status', authenticateToken, updateServiceStatus);
router.patch('/services/:id', authenticateToken, updateService);

export default router;