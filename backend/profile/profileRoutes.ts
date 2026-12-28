import { Router } from 'express';

import {
    getPublicUserProfile,
    getMyUserProfile,
    updateMyUserProfile,
} from './profileController.ts';

import {
    authenticateToken,
} from '../middleware/authMiddleware.ts';

const router = Router();

router.get('/users/:id/profile', getPublicUserProfile);

router.get('/me/profile', authenticateToken, getMyUserProfile);

router.patch('/me/profile', authenticateToken, updateMyUserProfile);

export default router;