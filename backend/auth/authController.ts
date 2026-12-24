
import type { Request, Response } from 'express';
import argon2 from 'argon2';

import { pool } from '../db.ts';
import type { AuthRequest } from '../middleware/authMiddleware.ts';
import {
  registerSchema,
  loginSchema,
  verifyEmailSchema,
  resendVerificationSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  changePasswordSchema,
  twoFactorChallengeSchema,
twoFactorCodeSchema,
twoFactorRecoverySchema,
} from './authValidation.ts';

import {
  loginUser,
  refreshUser,
  logoutUser,
  sendVerificationEmail,
  verifyUserEmail,
  sendPasswordResetEmail,
  resetUserPassword,
  changeUserPassword,
  getCurrentUserProfile,
  startTwoFactorEnrollment,
confirmTwoFactorEnrollment,
verifyTwoFactorLoginCode,
verifyTwoFactorRecoveryCode,
} from './authService.ts';

// REGISTER

export async function register(req: Request, res: Response) {
  try {
    const result = registerSchema.safeParse(req.body);

    if (!result.success) {
      return res.status(400).json({
        error: 'Invalid registration data',
        details: result.error.issues,
      });
    }

    const { email, password, firstName, lastName, timezone } = result.data;

    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
    });

    const normalizedEmail = email.toLowerCase();

    const { rows } = await pool.query(
      'SELECT tv.register_user($1, $2, $3, $4, $5) AS id',
      [
        normalizedEmail,
        passwordHash,
        firstName,
        lastName,
        timezone,
      ]
    );

    // Email delivery failure must not undo account creation.
    try {
      await sendVerificationEmail(normalizedEmail);
    } catch (emailError) {
      console.error('Verification email delivery failed:', emailError);
    }

    return res.status(201).json({
      message: 'Account created. Please check your email to verify it.',
      userId: rows[0].id,
    });
  } catch (error: unknown) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === '23505'
    ) {
      return res.status(409).json({
        error: 'An account with this email already exists',
      });
    }

    console.error('Registration error:', error);

    return res.status(500).json({
      error: 'Registration failed',
    });
  }
}

// LOGIN

export async function login(req: Request, res: Response) {
  try {
    const result = loginSchema.safeParse(req.body);

    if (!result.success) {
      return res.status(400).json({
        error: 'Invalid login data',
      });
    }

    const { email, password } = result.data;

    const resultUser = await loginUser(
      email.toLowerCase(),
      password
    );

    if (!resultUser) {
      return res.status(401).json({
        error: 'Invalid email or password, or email not verified',
      });
    }

    return res.status(200).json({
      message: resultUser.stage === '2fa-required'
        ? 'Two-factor authentication required'
        : 'Two-factor authentication enrollment required',
      stage: resultUser.stage,
      challengeToken: resultUser.challengeToken,
    });
  } catch (error: unknown) {
    console.error('Login error:', error);

    return res.status(500).json({
      error: 'Login failed',
    });
  }
}
// REFRESH TOKEN

export async function refresh(req: Request, res: Response) {
  try {
    const refreshToken = req.cookies?.refreshToken;

    if (!refreshToken) {
      return res.status(401).json({
        error: 'Refresh token required',
      });
    }

    const result = await refreshUser(refreshToken);

    if (!result) {
      res.clearCookie('refreshToken', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/api/auth',
      });

      return res.status(401).json({
        error: 'Invalid or expired refresh token',
      });
    }

    res.cookie('refreshToken', result.refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/auth',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    return res.status(200).json({
      message: 'Token refreshed successfully',
      user: result.user,
      accessToken: result.accessToken,
    });
  } catch (error: unknown) {
    console.error('Refresh error:', error);

    return res.status(500).json({
      error: 'Token refresh failed',
    });
  }
}

// LOGOUT

export async function logout(req: Request, res: Response) {
  try {
    const refreshToken = req.cookies?.refreshToken;

    if (refreshToken) {
      await logoutUser(refreshToken);
    }

    res.clearCookie('refreshToken', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/auth',
    });

    return res.status(200).json({
      message: 'Logout successful',
    });
  } catch (error: unknown) {
    console.error('Logout error:', error);

    return res.status(500).json({
      error: 'Logout failed',
    });
  }
}

// VERIFY EMAIL

export async function verifyEmail(req: Request, res: Response) {
  const result = verifyEmailSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      error: 'Invalid verification data',
    });
  }

  try {
    const verified = await verifyUserEmail(result.data.token);

    if (!verified) {
      return res.status(400).json({
        error: 'Invalid or expired verification link',
      });
    }

    return res.status(200).json({
      message: 'Email verified successfully. You can now log in.',
    });
  } catch (error: unknown) {
    console.error('Email verification error:', error);

    return res.status(500).json({
      error: 'Email verification failed',
    });
  }
}

// RESEND VERIFICATION EMAIL

export async function resendVerification(req: Request, res: Response) {
  const result = resendVerificationSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      error: 'Invalid email address',
    });
  }

  try {
    await sendVerificationEmail(result.data.email.toLowerCase());

    return res.status(200).json({
      message: 'If the account requires verification, an email will be sent.',
    });
  } catch (error: unknown) {
    console.error('Resend verification error:', error);

    return res.status(503).json({
      error: 'Email delivery is temporarily unavailable. Please try again.',
    });
  }
}

// FORGOT PASSWORD

export async function forgotPassword(req: Request, res: Response) {
  const result = forgotPasswordSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      error: 'Invalid email address',
    });
  }

  try {
    await sendPasswordResetEmail(result.data.email.toLowerCase());

    return res.status(200).json({
      message: 'If an account exists with this email, password reset instructions will be sent.',
    });
  } catch (error: unknown) {
    console.error('Forgot password error:', error);

    return res.status(503).json({
      error: 'Password reset email delivery is temporarily unavailable.',
    });
  }
}

// RESET PASSWORD

export async function resetPassword(req: Request, res: Response) {
  const result = resetPasswordSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      error: 'Invalid password reset data',
      details: result.error.issues,
    });
  }

  try {
    const reset = await resetUserPassword(
      result.data.token,
      result.data.password
    );

    if (!reset) {
      return res.status(400).json({
        error: 'Invalid or expired password reset link',
      });
    }

    return res.status(200).json({
      message: 'Password reset successfully. Please log in again.',
    });
  } catch (error: unknown) {
    console.error('Password reset error:', error);

    return res.status(500).json({
      error: 'Password reset failed',
    });
  }
}

// CHANGE PASSWORD

export async function changePassword(req: AuthRequest, res: Response) {
  const result = changePasswordSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      error: 'Invalid password data',
      details: result.error.issues,
    });
  }

  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({
        error: 'Authentication required',
      });
    }

    const changed = await changeUserPassword(
      userId,
      result.data.currentPassword,
      result.data.newPassword
    );

    if (!changed) {
      return res.status(400).json({
        error: 'Current password is incorrect or password could not be changed',
      });
    }

    return res.status(200).json({
      message: 'Password changed successfully. Please log in again.',
    });
  } catch (error: unknown) {
    console.error('Change password error:', error);

    return res.status(500).json({
      error: 'Password change failed',
    });
  }
}

// CURRENT USER PROFILE

export async function me(req: AuthRequest, res: Response) {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({
        error: 'Authentication required',
      });
    }

    const user = await getCurrentUserProfile(userId);

    if (!user) {
      return res.status(404).json({
        error: 'User not found',
      });
    }

    return res.status(200).json({
      user,
    });
  } catch (error: unknown) {
    console.error('Get profile error:', error);

    return res.status(500).json({
      error: 'Failed to retrieve user profile',
    });
  }
}
// TWO-FACTOR ENROLLMENT

export async function enrollTwoFactor(req: Request, res: Response) {
  const result = twoFactorChallengeSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({ error: 'Invalid challenge data' });
  }

  try {
    const enrollment = await startTwoFactorEnrollment(
      result.data.challengeToken
    );

    if (!enrollment) {
      return res.status(401).json({
        error: 'Invalid or expired enrollment challenge',
      });
    }

    return res.status(200).json({
      message: 'Scan this QR code with your authenticator app',
      ...enrollment,
    });
  } catch (error: unknown) {
    console.error('2FA enrollment error:', error);
    return res.status(500).json({ error: '2FA enrollment failed' });
  }
}

// CONFIRM TWO-FACTOR ENROLLMENT

export async function confirmTwoFactor(
  req: Request,
  res: Response
) {
  const result = twoFactorCodeSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      error: 'Invalid two-factor authentication data',
    });
  }

  try {
    const session = await confirmTwoFactorEnrollment(
      result.data.challengeToken,
      result.data.code
    );

    if (!session) {
      return res.status(401).json({
        error: 'Invalid or expired challenge',
      });
    }

    if ('retryChallengeToken' in session) {
      return res.status(401).json({
        error: 'Incorrect authenticator code. Please try again.',
        challengeToken: session.retryChallengeToken,
      });
    }

    res.cookie('refreshToken', session.refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/api/auth',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    return res.status(200).json({
      message: 'Two-factor authentication enabled successfully',
      user: session.user,
      accessToken: session.accessToken,
      recoveryCodes: session.recoveryCodes,
    });
  } catch (error: unknown) {
    console.error('Two-factor confirmation error:', error);

    return res.status(500).json({
      error: 'Unable to confirm two-factor authentication',
    });
  }
}
// TWO-FACTOR LOGIN

export async function verifyTwoFactor(
  req: Request,
  res: Response
) {
  const result = twoFactorCodeSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      error: 'Invalid two-factor authentication data',
    });
  }

  try {
    const session = await verifyTwoFactorLoginCode(
      result.data.challengeToken,
      result.data.code
    );

    if (!session) {
      return res.status(401).json({
        error: 'Invalid or expired challenge',
      });
    }

    if ('retryChallengeToken' in session) {
      return res.status(401).json({
        error: 'Incorrect authenticator code. Please try again.',
        challengeToken: session.retryChallengeToken,
      });
    }

    res.cookie('refreshToken', session.refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/api/auth',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    return res.status(200).json({
      message: 'Two-factor authentication successful',
      user: session.user,
      accessToken: session.accessToken,
    });
  } catch (error: unknown) {
    console.error('Two-factor verification error:', error);

    return res.status(500).json({
      error: 'Unable to verify two-factor authentication',
    });
  }
}

// TWO-FACTOR RECOVERY LOGIN

export async function verifyTwoFactorRecovery(req: Request, res: Response) {
  const result = twoFactorRecoverySchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({ error: 'Invalid recovery data' });
  }

  try {
    const session = await verifyTwoFactorRecoveryCode(
      result.data.challengeToken,
      result.data.recoveryCode
    );

    if (!session) {
  return res.status(401).json({
    error: 'Invalid or expired challenge',
  });
}

if ('retryChallengeToken' in session) {
  return res.status(401).json({
    error: 'Incorrect recovery code. Please try again.',
    challengeToken: session.retryChallengeToken,
  });
}

    res.cookie('refreshToken', session.refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/auth',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    return res.status(200).json({
      message: 'Recovery code accepted',
      user: session.user,
      accessToken: session.accessToken,
    });
  } catch (error: unknown) {
    console.error('2FA recovery error:', error);
    return res.status(500).json({
      error: '2FA recovery failed',
    });
  }
}