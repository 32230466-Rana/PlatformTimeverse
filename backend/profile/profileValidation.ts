import { z } from 'zod';

const isValidTimezone = (timezone: string) => {
    try {
        new Intl.DateTimeFormat('en-US', {
            timeZone: timezone,
        });
        return true;
    } catch {
        return false;
    }
};

export const updateProfileSchema = z.object({
    firstName: z.string().trim().min(1).max(50).optional(),
    lastName: z.string().trim().min(1).max(50).optional(),
    bio: z.string().trim().nullable().optional(),
    profileImage: z.string().trim().nullable().optional(),
    location: z.string().trim().max(100).nullable().optional(),
    timezone: z.string()
        .trim()
        .min(1)
        .max(100)
        .refine(isValidTimezone, 'Invalid timezone')
        .optional(),
}).strict().refine(
    (data) => Object.keys(data).length > 0,
    'At least one profile field must be provided'
);

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;