import type { Response } from 'express';
import type { AuthRequest } from '../middleware/authMiddleware.ts';

import {
    categoryQuerySchema,
    createCategorySchema,
} from './categoryValidation.ts';

import {
    listCategories,
    addCategory,
} from './categoryService.ts';

export async function getCategories(req: AuthRequest, res: Response) {
    const parsed = categoryQuerySchema.safeParse(req.query);

    if (!parsed.success) {
        return res.status(400).json({
            message: 'Invalid category query',
            errors: parsed.error.flatten(),
        });
    }

    try {
        const { search, page, limit } = parsed.data;
        const data = await listCategories(search ?? null, page, limit);

        return res.status(200).json({
            data,
            pagination: {
                page,
                limit,
                total: Number(data[0]?.total_count ?? 0),
                totalPages: Math.ceil(
                    Number(data[0]?.total_count ?? 0) / limit
                ),
            },
        });
    } catch {
        return res.status(500).json({
            message: 'Failed to retrieve categories',
        });
    }
}

export async function createCategory(req: AuthRequest, res: Response) {
    const parsed = createCategorySchema.safeParse(req.body);

    if (!parsed.success) {
        return res.status(400).json({
            message: 'Invalid category data',
            errors: parsed.error.flatten(),
        });
    }

    try {
        const userId = req.user?.id;

        if (!userId) {
            return res.status(401).json({
                message: 'Authentication required',
            });
        }

        const data = await addCategory(userId, parsed.data.name);

        return res.status(201).json({
            message: 'Category created or already exists',
            data,
        });
    } catch {
        return res.status(400).json({
            message: 'Unable to create category',
        });
    }
}
