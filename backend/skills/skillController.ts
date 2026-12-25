
import type {
    Response,
    NextFunction,
} from 'express';

import type {
    AuthRequest,
} from '../middleware/authMiddleware.ts';

import * as skillService from './skillService.ts';

import {
    getSkillsQuerySchema,
    createSkillSchema,
    skillIdSchema,
} from './skillValidation.ts';

export async function getSkills(
    req: AuthRequest,
    res: Response,
    next: NextFunction
) {
    try {
        const validation = getSkillsQuerySchema.safeParse(req.query);

        if (!validation.success) {
            return res.status(400).json({
                message: 'Invalid query parameters',
                errors: validation.error.flatten(),
            });
        }

        const { search, page, limit } = validation.data;

        const skills = await skillService.listSkills(
            search ?? null,
            page,
            limit
        );

        const total = skills.length > 0
            ? Number(skills[0].total_count)
            : 0;

        return res.status(200).json({
            data: skills,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit),
            },
        });
    } catch (error) {
        next(error);
    }
}

export async function createSkill(
    req: AuthRequest,
    res: Response,
    next: NextFunction
) {
    try {
        const userId = req.user?.id;

        if (!userId) {
            return res.status(401).json({
                message: 'Unauthorized',
            });
        }

        const validation = createSkillSchema.safeParse(req.body);

        if (!validation.success) {
            return res.status(400).json({
                message: 'Invalid skill data',
                errors: validation.error.flatten(),
            });
        }

        const skill = await skillService.createSkill(
            userId,
            validation.data.name
        );

        return res.status(201).json({
            message: 'Skill created or already exists',
            data: skill,
        });
    } catch (error) {
        next(error);
    }
}

export async function getMySkills(
    req: AuthRequest,
    res: Response,
    next: NextFunction
) {
    try {
        const userId = req.user?.id;

        if (!userId) {
            return res.status(401).json({
                message: 'Unauthorized',
            });
        }

        const skills = await skillService.listUserSkills(userId);

        return res.status(200).json({ data: skills });
    } catch (error) {
        next(error);
    }
}

export async function addMySkill(
    req: AuthRequest,
    res: Response,
    next: NextFunction
) {
    try {
        const userId = req.user?.id;

        if (!userId) {
            return res.status(401).json({
                message: 'Unauthorized',
            });
        }

        const validation = skillIdSchema.safeParse(req.params);

        if (!validation.success) {
            return res.status(400).json({
                message: 'Invalid skill ID',
                errors: validation.error.flatten(),
            });
        }

        await skillService.addSkillToUser(
            userId,
            validation.data.skillId
        );

        return res.status(204).send();
    } catch (error) {
        next(error);
    }
}

export async function removeMySkill(
    req: AuthRequest,
    res: Response,
    next: NextFunction
) {
    try {
        const userId = req.user?.id;

        if (!userId) {
            return res.status(401).json({
                message: 'Unauthorized',
            });
        }

        const validation = skillIdSchema.safeParse(req.params);

        if (!validation.success) {
            return res.status(400).json({
                message: 'Invalid skill ID',
                errors: validation.error.flatten(),
            });
        }

        await skillService.removeSkillFromUser(
            userId,
            validation.data.skillId
        );

        return res.status(204).send();
    } catch (error) {
        next(error);
    }
}
