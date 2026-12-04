import crypto from 'crypto';

const SCRYPT_KEYLEN = 64;
const PBKDF2_ITERATIONS = 100000;
const PBKDF2_KEYLEN = 32;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, PBKDF2_KEYLEN, 'sha256');
  return `pbkdf2$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash) {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 3) {
    return false;
  }
  const [algo, saltHex, originalHex] = parts;

  if (algo === 'pbkdf2') {
    if (!/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(originalHex)) {
      return false;
    }
    const saltBytes = Buffer.from(saltHex, 'hex');
    const derived = crypto.pbkdf2Sync(password, saltBytes, PBKDF2_ITERATIONS, PBKDF2_KEYLEN, 'sha256');
    const original = Buffer.from(originalHex, 'hex');
    if (derived.length !== original.length) {
      return false;
    }
    return crypto.timingSafeEqual(derived, original);
  }

  if (algo === 'scrypt') {
    const derived = crypto.scryptSync(password, saltHex, SCRYPT_KEYLEN);
    const original = Buffer.from(originalHex, 'hex');
    if (derived.length !== original.length) {
      return false;
    }
    return crypto.timingSafeEqual(derived, original);
  }

  return false;
}

export function verifySecretConstantTime(input: string, expected: string): boolean {
  if (!input || !expected) return false;
  const inputDigest = crypto.createHash('sha256').update(input).digest();
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(inputDigest, expectedDigest);
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Generates an opaque, non-guessable QR identifier containing zero personal or financial data.
 */
export function generateQrToken(): string {
  return `SSP-${crypto.randomBytes(12).toString('hex').toUpperCase()}`;
}

