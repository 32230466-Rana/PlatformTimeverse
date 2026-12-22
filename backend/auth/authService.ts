
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import {
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';

import { pool } from '../db.ts';
import { sendAuthEmail } from '../email/emailService.ts';

import {
  findUserByEmail,
  revokeRefreshToken,
  issueVerificationToken,
  issuePasswordReset,
  verifyEmail as verifyEmailToken,
  resetPassword as resetPasswordToken,
  getAuthProfile,
  getPasswordHash,
  changePassword as updatePassword,
} from './authRepository.ts';

const ACCESS_TOKEN_LIFETIME = 15 * 60;
const REFRESH_TOKEN_LIFETIME = 7 * 24 * 60 * 60;
const ACCOUNT_TOKEN_LIFETIME = 15 * 60;

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function createAccountToken() {
  const token = randomBytes(32).toString('base64url');

  return {
    token,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + ACCOUNT_TOKEN_LIFETIME * 1000),
  };
}

function getAppBaseUrl(): string {
  return (process.env.APP_BASE_URL || 'http://localhost:5173')
    .replace(/\/+$/, '');
}

function getAccessToken(userId: string, role: string): string {
  const secret = process.env.ACCESS_TOKEN_SECRET;

  if (!secret) {
    throw new Error('Access token secret is missing');
  }

  return jwt.sign(
    { role },
    secret,
    {
      subject: userId,
      algorithm: 'HS256',
      expiresIn: ACCESS_TOKEN_LIFETIME,
    }
  );
}

// LOGIN

export async function loginUser(email: string, password: string) {
  const user = await findUserByEmail(email);

  if (!user || !user.is_active) {
    return null;
  }

  const passwordMatches = await argon2.verify(
    user.password_hash,
    password
  );

  if (!passwordMatches || !user.email_verified_at) {
    return null;
  }

  const accessToken = getAccessToken(user.id, user.role);

  const refreshToken = randomBytes(32).toString('base64url');
  const refreshTokenHash = hashToken(refreshToken);
  const sessionId = randomUUID();

  const expiresAt = new Date(
    Date.now() + REFRESH_TOKEN_LIFETIME * 1000
  );

  await pool.query(
    'SELECT tv.create_session($1, $2, $3, $4)',
    [user.id, sessionId, refreshTokenHash, expiresAt]
  );

  return {
    user: {
      id: user.id,
      role: user.role,
    },
    accessToken,
    refreshToken,
  };
}

// REFRESH TOKEN

export async function refreshUser(refreshToken: string) {
  const newRefreshToken = randomBytes(32).toString('base64url');

  const oldTokenHash = hashToken(refreshToken);
  const newTokenHash = hashToken(newRefreshToken);

  const expiresAt = new Date(
    Date.now() + REFRESH_TOKEN_LIFETIME * 1000
  );

  const { rows } = await pool.query(
    'SELECT * FROM tv.refresh_session($1, $2, $3)',
    [oldTokenHash, newTokenHash, expiresAt]
  );

  const user = rows[0];

  if (!user) {
    return null;
  }

  const accessToken = getAccessToken(user.user_id, user.role);

  return {
    user: {
      id: user.user_id,
      role: user.role,
    },
    accessToken,
    refreshToken: newRefreshToken,
  };
}

// LOGOUT

export async function logoutUser(refreshToken: string) {
  return revokeRefreshToken(hashToken(refreshToken));
}

// EMAIL VERIFICATION

export async function sendVerificationEmail(email: string): Promise<void> {
  const accountToken = createAccountToken();

  const issued = await issueVerificationToken(
    email,
    accountToken.tokenHash,
    accountToken.expiresAt
  );

  if (!issued) {
    return;
  }

  const link = `${getAppBaseUrl()}/verify-email?token=${encodeURIComponent(accountToken.token)}`;

  await sendAuthEmail({
    to: email,
    subject: 'Verify your TimeVerse email',
    message: 'Please verify your email address to activate your TimeVerse account.',
    link,
  });
}

export async function verifyUserEmail(token: string): Promise<boolean> {
  try {
    return await verifyEmailToken(hashToken(token));
  } catch {
    return false;
  }
}

// FORGOT PASSWORD

export async function sendPasswordResetEmail(email: string): Promise<void> {
  const accountToken = createAccountToken();

  const issued = await issuePasswordReset(
    email,
    accountToken.tokenHash,
    accountToken.expiresAt
  );

  if (!issued) {
    return;
  }

  const link = `${getAppBaseUrl()}/reset-password?token=${encodeURIComponent(accountToken.token)}`;

  await sendAuthEmail({
    to: email,
    subject: 'Reset your TimeVerse password',
    message: 'Use the following link to reset your TimeVerse password.',
    link,
  });
}

// RESET PASSWORD

export async function resetUserPassword(
  token: string,
  newPassword: string
): Promise<boolean> {
  const newHash = await argon2.hash(newPassword, {
    type: argon2.argon2id,
  });

  try {
    return await resetPasswordToken(hashToken(token), newHash);
  } catch {
    return false;
  }
}

// CHANGE PASSWORD

export async function changeUserPassword(
  userId: string,
  currentPassword: string,
  newPassword: string
): Promise<boolean> {
  const currentHash = await getPasswordHash(userId);

  if (!currentHash) {
    return false;
  }

  const passwordMatches = await argon2.verify(
    currentHash,
    currentPassword
  );

  if (!passwordMatches) {
    return false;
  }

  const newHash = await argon2.hash(newPassword, {
    type: argon2.argon2id,
  });

  return updatePassword(userId, currentHash, newHash);
}

// CURRENT USER PROFILE

export async function getCurrentUserProfile(userId: string) {
  return getAuthProfile(userId);
}
