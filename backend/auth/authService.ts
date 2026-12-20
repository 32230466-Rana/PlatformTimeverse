
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import {
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';

import { pool } from '../db.ts';
import {
  findUserByEmail, revokeRefreshToken,} from './authRepository.ts';

const ACCESS_TOKEN_LIFETIME = 15 * 60;
const REFRESH_TOKEN_LIFETIME = 7 * 24 * 60 * 60;

export async function loginUser(email: string, password: string) {
  const user = await findUserByEmail(email);

  if (!user || !user.is_active) {
    return null;
  }

  const passwordMatches = await argon2.verify(
    user.password_hash,
    password
  );

  if (!passwordMatches) {
    return null;
  }

  const secret = process.env.ACCESS_TOKEN_SECRET;

  if (!secret) {
    throw new Error('Access token secret is missing');
  }

  const accessToken = jwt.sign(
    { role: user.role },
    secret,
    {
      subject: user.id,
      algorithm: 'HS256',
      expiresIn: ACCESS_TOKEN_LIFETIME,
    }
  );

  const refreshToken = randomBytes(32).toString('base64url');

  const refreshTokenHash = createHash('sha256')
    .update(refreshToken)
    .digest('hex');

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
export async function refreshUser(refreshToken: string) {
  const secret = process.env.ACCESS_TOKEN_SECRET;

  if (!secret) {
    throw new Error('Access token secret is missing');
  }
  

  // Generate a replacement refresh token.
  const newRefreshToken = randomBytes(32).toString('base64url');

  // Store only its SHA-256 hash in the database.
  const oldTokenHash = createHash('sha256')
    .update(refreshToken)
    .digest('hex');

  const newTokenHash = createHash('sha256')
    .update(newRefreshToken)
    .digest('hex');

  const expiresAt = new Date(
    Date.now() + REFRESH_TOKEN_LIFETIME * 1000
  );

  // Rotate the old refresh token in the database.
  const { rows } = await pool.query(
    'SELECT * FROM tv.refresh_session($1, $2, $3)',
    [oldTokenHash, newTokenHash, expiresAt]
  );

  const user = rows[0];

  if (!user) {
    return null;
  }

  // Issue a new access token.
  const accessToken = jwt.sign(
    { role: user.role },
    secret,
    {
      subject: user.user_id,
      algorithm: 'HS256',
      expiresIn: ACCESS_TOKEN_LIFETIME,
    }
  );

  return {
    user: {
      id: user.user_id,
      role: user.role,
    },
    accessToken,
    refreshToken: newRefreshToken,
  };
}
export async function logoutUser(refreshToken: string) {
  const tokenHash = createHash('sha256')
    .update(refreshToken)
    .digest('hex');

  return revokeRefreshToken(tokenHash);
}