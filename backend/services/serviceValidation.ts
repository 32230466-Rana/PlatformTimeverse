
import { z } from 'zod';

// Validate service listing filters and pagination.
export const getServicesSchema = z.object({
    categoryId: z.uuid().optional(),
    providerId: z.uuid().optional(),
    search: z.string().trim().max(150).optional(),
    minCost: z.coerce.number().int().positive().optional(),
    maxCost: z.coerce.number().int().positive().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20)
}).strict().refine(
    data =>
        data.minCost === undefined ||
        data.maxCost === undefined ||
        data.minCost <= data.maxCost,
    {
        message: 'Minimum cost cannot exceed maximum cost.',
        path: ['maxCost']
    }
);

// Validate service ID parameters.
export const serviceIdSchema = z.object({
    id: z.uuid()
}).strict();

// Validate service creation.
export const createServiceSchema = z.object({
    categoryId: z.uuid(),
    title: z.string().trim().min(1).max(150),
    description: z.string().trim().min(1),
    durationMinutes: z.number().int().positive().max(2147483647)
        .refine(value => value % 30 === 0, {
            message: 'Duration must be a multiple of 30 minutes.'
        }),
    costMinutes: z.number().int().positive()
        .max(Number.MAX_SAFE_INTEGER)
}).strict();

// Validate partial service updates.
export const updateServiceSchema = z.object({
    title: z.string().trim().min(1).max(150).optional(),
    description: z.string().trim().min(1).optional(),
    categoryId: z.uuid().optional(),
    durationMinutes: z.number().int().positive().max(2147483647)
        .refine(value => value % 30 === 0, {
            message: 'Duration must be a multiple of 30 minutes.'
        }).optional(),
    costMinutes: z.number().int().positive()
        .max(Number.MAX_SAFE_INTEGER).optional()
}).strict().refine(
    data => Object.keys(data).length > 0,
    {
        message: 'At least one field must be provided.'
    }
);

// Validate service activation status.
export const serviceStatusSchema = z.object({
    isActive: z.boolean()
}).strict();
