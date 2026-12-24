
import { pool } from '../db.ts';

export interface LoginUser {
  id: string;
  password_hash: string;
  role: string;
  is_active: boolean;
  email_verified_at: Date | null;
}

export interface AuthProfile {
  id: string;
  email: string;
  role: string;
  is_active: boolean;
  email_verified_at: Date | null;
  created_at: Date;
  first_name: string | null;
  last_name: string | null;
  bio: string | null;
  profile_image: string | null;
  location: string | null;
  timezone: string | null;
}

export async function findUserByEmail(
  email: string
): Promise<LoginUser | null> {
  const { rows } = await pool.query(
    'SELECT * FROM tv.login_user_details($1)',
    [email]
  );

  return rows[0] ?? null;
}

export async function issueVerificationToken(
  email: string,
  tokenHash: string,
  expiresAt: Date
): Promise<boolean> {
  const { rows } = await pool.query(
    'SELECT tv.issue_verification_token($1, $2, $3) AS issued',
    [email, tokenHash, expiresAt]
  );

  return rows[0]?.issued ?? false;
}

export async function issuePasswordReset(
  email: string,
  tokenHash: string,
  expiresAt: Date
): Promise<boolean> {
  const { rows } = await pool.query(
    'SELECT tv.issue_password_reset($1, $2, $3) AS issued',
    [email, tokenHash, expiresAt]
  );

  return rows[0]?.issued ?? false;
}

export async function verifyEmail(
  tokenHash: string
): Promise<boolean> {
  const { rows } = await pool.query(
    'SELECT tv.verify_email($1) AS verified',
    [tokenHash]
  );

  return rows[0]?.verified ?? false;
}

export async function resetPassword(
  tokenHash: string,
  newPasswordHash: string
): Promise<boolean> {
  const { rows } = await pool.query(
    'SELECT tv.reset_password($1, $2) AS reset',
    [tokenHash, newPasswordHash]
  );

  return rows[0]?.reset ?? false;
}

export async function getAuthProfile(
  userId: string
): Promise<AuthProfile | null> {
  const { rows } = await pool.query(
    'SELECT * FROM tv.get_auth_profile($1)',
    [userId]
  );

  return rows[0] ?? null;
}

export async function getPasswordHash(
  userId: string
): Promise<string | null> {
  const { rows } = await pool.query(
    'SELECT tv.get_password_hash($1) AS password_hash',
    [userId]
  );

  return rows[0]?.password_hash ?? null;
}

export async function changePassword(
  userId: string,
  expectedHash: string,
  newHash: string
): Promise<boolean> {
  const { rows } = await pool.query(
    'SELECT tv.change_password($1, $2, $3) AS changed',
    [userId, expectedHash, newHash]
  );

  return rows[0]?.changed ?? false;
}

export async function revokeRefreshToken(
  tokenHash: string
): Promise<boolean> {
  const { rows } = await pool.query(
    'SELECT tv.logout_session($1) AS revoked',
    [tokenHash]
  );

  return rows[0]?.revoked ?? false;
}
// TWO-FACTOR CHALLENGES

export async function issueTwoFactorChallenge(
  userId: string,
  purpose: string,
  tokenHash: string,
  expiresAt: Date
): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT tv.issue_two_factor_challenge($1, $2, $3, $4) AS issued`,
    [userId, purpose, tokenHash, expiresAt]
  );

  return rows[0]?.issued ?? false;
}

export async function consumeTwoFactorChallenge(
  tokenHash: string,
  purpose: string
): Promise<string | null> {
  const { rows } = await pool.query(
    `SELECT tv.consume_two_factor_challenge($1, $2) AS user_id`,
    [tokenHash, purpose]
  );

  return rows[0]?.user_id ?? null;
}

// TWO-FACTOR ENROLLMENT

export async function beginTwoFactorEnrollment(
  userId: string,
  encryptedSecret: string
): Promise<void> {
  await pool.query(
    `SELECT tv.begin_two_factor_enrollment($1, $2)`,
    [userId, encryptedSecret]
  );
}

export async function confirmTwoFactorEnrollment(
  userId: string,
  verifiedStep: number | null,
  recoveryCodeHashes: string[]
): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT tv.confirm_two_factor_enrollment($1, $2, $3) AS confirmed`,
    [userId, verifiedStep, recoveryCodeHashes]
  );

  return rows[0]?.confirmed ?? false;
}

// TWO-FACTOR LOGIN

export async function verifyTwoFactorLogin(
  userId: string,
  verifiedStep: number | null
): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT tv.verify_two_factor_login($1, $2) AS verified`,
    [userId, verifiedStep]
  );

  return rows[0]?.verified ?? false;
}

export async function consumeTwoFactorRecoveryCode(
  userId: string,
  codeHash: string
): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT tv.consume_two_factor_recovery_code($1, $2) AS consumed`,
    [userId, codeHash]
  );

  return rows[0]?.consumed ?? false;
}
export interface TwoFactorAuthData {
  secret_encrypted: string | null;
  is_enabled: boolean;
  last_used_step: string | number | null;
}

export async function getTwoFactorAuthData(
  userId: string
): Promise<TwoFactorAuthData | null> {
  const { rows } = await pool.query(
    'SELECT * FROM tv.get_two_factor_auth_data($1)',
    [userId]
  );

  return rows[0] ?? null;
}