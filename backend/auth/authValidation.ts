
import { z } from 'zod';

const emailSchema = z.string().trim().max(255).pipe(
  z.email()
);

const passwordSchema = z.string().min(8).max(128);

const tokenSchema = z.string().min(1).max(256);

// Registration
export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  firstName: z.string().trim().min(1).max(50),
  lastName: z.string().trim().min(1).max(50),
  timezone: z.string().trim().min(1).max(100),
});

// Login
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});

// Email verification
export const verifyEmailSchema = z.object({
  token: tokenSchema,
});

// Resend verification email
export const resendVerificationSchema = z.object({
  email: emailSchema,
});

// Forgot password
export const forgotPasswordSchema = z.object({
  email: emailSchema,
});

// Reset password
export const resetPasswordSchema = z.object({
  token: tokenSchema,
  password: passwordSchema,
});

// Change password
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
}).refine(
  data => data.currentPassword !== data.newPassword,
  {
    message: 'New password must be different from current password.',
    path: ['newPassword'],
  }
);
// Two-factor authentication

export const twoFactorChallengeSchema = z.object({
  challengeToken: z.string().min(1).max(512),
});

export const twoFactorCodeSchema = z.object({
  challengeToken: z.string().min(1).max(512),
  code: z.string().regex(/^\d{6}$/, 'Code must contain exactly 6 digits'),
});

export const twoFactorRecoverySchema = z.object({
  challengeToken: z.string().min(1).max(512),
  recoveryCode: z.string().regex(
    /^[A-F0-9]{10}$/,
    'Invalid recovery code format'
  ),
});