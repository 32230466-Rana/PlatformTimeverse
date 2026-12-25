import { z } from 'zod';

export const categoryQuerySchema = z.object({
    search: z.string().trim().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict();

export const createCategorySchema = z.object({
    name: z.string().trim().min(1).max(100),
}).strict();
