import { Router } from 'express';

import {
    getSkills,
    createSkill,
    getMySkills,
    addMySkill,
    removeMySkill,
} from './skillController.ts';

import {
    authenticateToken,
} from '../middleware/authMiddleware.ts';

const router = Router();

// Public skill catalog
router.get('/skills', getSkills);

// Create or retrieve an existing skill
router.post('/skills', authenticateToken, createSkill);

// Authenticated user's skills
router.get('/me/skills', authenticateToken, getMySkills);
router.put('/me/skills/:skillId', authenticateToken, addMySkill);
router.delete('/me/skills/:skillId', authenticateToken, removeMySkill);

export default router;