import { Router } from 'express';

import {
    getCategories,
    createCategory,
} from './categoryController.ts';

import { authenticateToken } from '../middleware/authMiddleware.ts';

const router = Router();

router.get('/categories', getCategories);
router.post('/categories', authenticateToken, createCategory);

export default router;
