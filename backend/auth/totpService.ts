
import {
  generateSecret,
  generateURI,
  verify,
} from 'otplib';

import QRCode from 'qrcode';
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from 'node:crypto';

const ISSUER = 'TimeVerse';
const CODE_DIGITS = 6;
const CODE_PERIOD = 30;

function getEncryptionKey(): Buffer {
  const encodedKey = process.env.TOTP_ENCRYPTION_KEY;

  if (!encodedKey) {
    throw new Error('TOTP encryption key is missing');
  }

  const key = Buffer.from(encodedKey, 'base64');

  if (key.length !== 32) {
    throw new Error('TOTP encryption key must be 32 bytes');
  }

  return key;
}

// Encrypt the authenticator secret before database storage.
export function encryptSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    'aes-256-gcm',
    getEncryptionKey(),
    iv
  );

  const encrypted = Buffer.concat([
    cipher.update(secret, 'utf8'),
    cipher.final(),
  ]);

  const authTag = cipher.getAuthTag();

  return [
    iv.toString('base64'),
    authTag.toString('base64'),
    encrypted.toString('base64'),
  ].join('.');
}

// Decrypt the authenticator secret when verification is needed.
export function decryptSecret(encryptedSecret: string): string {
  const [ivEncoded, tagEncoded, dataEncoded] =
    encryptedSecret.split('.');

  if (!ivEncoded || !tagEncoded || !dataEncoded) {
    throw new Error('Invalid encrypted TOTP secret');
  }

  const decipher = createDecipheriv(
    'aes-256-gcm',
    getEncryptionKey(),
    Buffer.from(ivEncoded, 'base64')
  );

  decipher.setAuthTag(Buffer.from(tagEncoded, 'base64'));

  return Buffer.concat([
    decipher.update(Buffer.from(dataEncoded, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

// Generate a new authenticator secret.
export function createTotpSecret(): string {
  return generateSecret({ length: 20 });
}

// Generate the QR code for Google Authenticator.
export async function createTotpQRCode(
  secret: string,
  email: string
): Promise<string> {
  const uri = generateURI({
    issuer: ISSUER,
    label: email,
    secret,
    algorithm: 'sha1',
    digits: CODE_DIGITS,
    period: CODE_PERIOD,
  });

  return QRCode.toDataURL(uri);
}

// Verify a submitted authenticator code.
// Verify a submitted authenticator code and return its time step.
export async function verifyTotpCode(
  secret: string,
  token: string,
  lastUsedStep?: number
): Promise<number | null> {
  if (!/^\d{6}$/.test(token)) {
    return null;
  }

  const currentStep = Math.floor(Date.now() / 30_000);

  const result = await verify({
    secret,
    token,
    algorithm: 'sha1',
    digits: CODE_DIGITS,
    period: CODE_PERIOD,
    epochTolerance: 30,
    ...(lastUsedStep !== undefined
      ? { afterTimeStep: lastUsedStep }
      : {}),
  });

  if (!result.valid) {
    return null;
  }

  return currentStep + (result.delta ?? 0);
}

// Generate cryptographically random recovery codes.
export function createRecoveryCodes(count = 10): string[] {
  return Array.from(
    { length: count },
    () => randomBytes(5).toString('hex').toUpperCase()
  );
}
