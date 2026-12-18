
import { z } from 'zod';

export const registerSchema = z.object({
  email: z.string().trim().email().max(255),

  password: z.string().min(8).max(128),

  firstName: z.string().trim().min(1).max(50),

  lastName: z.string().trim().min(1).max(50),

  timezone: z.string().trim().min(1).max(100),
});
