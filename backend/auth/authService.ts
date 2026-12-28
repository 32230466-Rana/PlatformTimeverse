
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import {
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import {
  encryptSecret,
  decryptSecret,
  createTotpSecret,
  createTotpQRCode,
  verifyTotpCode,
  createRecoveryCodes,
} from './totpService.ts';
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
    issueTwoFactorChallenge,
  getTwoFactorAuthData,
    consumeTwoFactorChallenge,
  beginTwoFactorEnrollment,
  confirmTwoFactorEnrollment as confirmTwoFactorEnrollmentInDatabase,
  verifyTwoFactorLogin,
  consumeTwoFactorRecoveryCode,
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

async function createTwoFactorChallenge(
  userId: string,
  purpose: string
): Promise<string> {
  const challengeToken = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  const issued = await issueTwoFactorChallenge(
    userId,
    purpose,
    hashToken(challengeToken),
    expiresAt
  );

  if (!issued) {
    throw new Error('Unable to issue two-factor challenge');
  }

  return challengeToken;
}

export async function createAuthenticatedSession(
  userId: string,
  role: string
) {
  const accessToken = getAccessToken(userId, role);
  const refreshToken = randomBytes(32).toString('base64url');
  const refreshTokenHash = hashToken(refreshToken);
  const sessionId = randomUUID();

  const expiresAt = new Date(
    Date.now() + REFRESH_TOKEN_LIFETIME * 1000
  );

  await pool.query(
    'SELECT tv.create_session($1, $2, $3, $4)',
    [userId, sessionId, refreshTokenHash, expiresAt]
  );

  return {
    user: { id: userId, role },
    accessToken,
    refreshToken,
  };
}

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

  const twoFactorData = await getTwoFactorAuthData(user.id);

  const purpose = twoFactorData?.is_enabled
    ? '2fa-login'
    : '2fa-enroll-begin';

  const challengeToken = await createTwoFactorChallenge(
    user.id,
    purpose
  );

  return {
    stage: twoFactorData?.is_enabled
      ? '2fa-required'
      : '2fa-enrollment-required',
    challengeToken,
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

// TWO-FACTOR ENROLLMENT

export async function startTwoFactorEnrollment(
  challengeToken: string
) {
  const userId = await consumeTwoFactorChallenge(
    hashToken(challengeToken),
    '2fa-enroll-begin'
  );

  if (!userId) {
    return null;
  }

  const profile = await getAuthProfile(userId);

  if (!profile) {
    return null;
  }

  const secret = createTotpSecret();
  const encryptedSecret = encryptSecret(secret);

  await beginTwoFactorEnrollment(userId, encryptedSecret);

  const qrCode = await createTotpQRCode(
    secret,
    profile.email
  );

  const nextChallenge = await createTwoFactorChallenge(
    userId,
    '2fa-enroll-confirm'
  );

  return {
    challengeToken: nextChallenge,
    qrCode,
    secret,
  };
}
export async function confirmTwoFactorEnrollment(
  challengeToken: string,
  code: string
) {
  const userId = await consumeTwoFactorChallenge(
    hashToken(challengeToken),
    '2fa-enroll-confirm'
  );

  if (!userId) {
    return null;
  }

  const twoFactorData = await getTwoFactorAuthData(userId);

  if (!twoFactorData?.secret_encrypted) {
    return null;
  }

  const secret = decryptSecret(twoFactorData.secret_encrypted);

  const lastUsedStep = twoFactorData.last_used_step === null
    ? undefined
    : Number(twoFactorData.last_used_step);

  const verifiedStep = await verifyTotpCode(
    secret,
    code,
    lastUsedStep
  );

  const recoveryCodes = verifiedStep === null
    ? []
    : createRecoveryCodes(10);

  const recoveryCodeHashes = recoveryCodes.map(hashToken);

  const confirmed = await confirmTwoFactorEnrollmentInDatabase(
  userId,
  verifiedStep,
  recoveryCodeHashes
);

  if (!confirmed) {
  const retryChallengeToken = await createTwoFactorChallenge(
    userId,
    '2fa-enroll-confirm'
  );

  return { retryChallengeToken };
}

  const profile = await getAuthProfile(userId);

  if (!profile) {
    return null;
  }

  const session = await createAuthenticatedSession(
    userId,
    profile.role
  );

  return {
    ...session,
    recoveryCodes,
  };
}
// TWO-FACTOR LOGIN VERIFICATION

export async function verifyTwoFactorLoginCode(
  challengeToken: string,
  code: string
) {
  const userId = await consumeTwoFactorChallenge(
    hashToken(challengeToken),
    '2fa-login'
  );

  if (!userId) return null;

  const twoFactorData = await getTwoFactorAuthData(userId);

  if (
    !twoFactorData?.is_enabled ||
    !twoFactorData.secret_encrypted
  ) {
    return null;
  }

  const secret = decryptSecret(twoFactorData.secret_encrypted);

  const lastUsedStep =
    twoFactorData.last_used_step === null
      ? undefined
      : Number(twoFactorData.last_used_step);

  const verifiedStep = await verifyTotpCode(
    secret,
    code,
    lastUsedStep
  );

  const verified = await verifyTwoFactorLogin(
    userId,
    verifiedStep
  );

  if (!verified || verifiedStep === null) {
    const retryChallengeToken = await createTwoFactorChallenge(
      userId,
      '2fa-login'
    );

    return { retryChallengeToken };
  }

  const profile = await getAuthProfile(userId);

  if (!profile) return null;

  return createAuthenticatedSession(userId, profile.role);
}
// TWO-FACTOR RECOVERY LOGIN

export async function verifyTwoFactorRecoveryCode(
  challengeToken: string,
  recoveryCode: string
) {
  const userId = await consumeTwoFactorChallenge(
    hashToken(challengeToken),
    '2fa-login'
  );

  if (!userId) {
    return null;
  }

  const consumed = await consumeTwoFactorRecoveryCode(
    userId,
    hashToken(recoveryCode)
  );

  if (!consumed) {
    const retryChallengeToken = await createTwoFactorChallenge(
      userId,
      '2fa-login'
    );

    return { retryChallengeToken };
  }

  const profile = await getAuthProfile(userId);

  if (!profile) {
    return null;
  }

  return createAuthenticatedSession(userId, profile.role);
}