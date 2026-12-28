import { z } from 'zod';

export const getSkillsQuerySchema = z.object({
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const createSkillSchema = z.object({
    name: z.string().trim().min(1).max(100),
}).strict();

export const skillIdSchema = z.object({
    skillId: z.string().uuid(),
});