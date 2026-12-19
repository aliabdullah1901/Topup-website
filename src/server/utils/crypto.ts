import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.ts';

const AES_ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const BCRYPT_ROUNDS = 10;

export function encrypt(plaintext: string): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(AES_ALGO, env.encryptionKey, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${authTag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decrypt(payload: string): string {
  const parts = payload.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted payload');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(dataB64, 'base64');

  const decipher = crypto.createDecipheriv(AES_ALGO, env.encryptionKey, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function safeDecrypt(payload: string | null | undefined): string {
  if (!payload) return '';
  try {
    return decrypt(payload);
  } catch {
    return '[Encrypted — Key Rotated]';
  }
}

export function blindIndex(value: string): string {
  const normalized = value.trim().toLowerCase();
  return crypto.createHmac('sha256', env.blindIndexKey).update(normalized, 'utf8').digest('hex');
}

export function hashToken(token: string): string {
  return crypto.createHmac('sha256', env.blindIndexKey).update(token.trim(), 'utf8').digest('hex');
}

export async function hashSecret(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_ROUNDS);
}

export function hashSecretSync(plain: string): string {
  return bcrypt.hashSync(plain, BCRYPT_ROUNDS);
}

export async function verifySecret(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export function generateAccessCode(length = 8): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export function generateInviteToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function verifyHmacSignature(rawBody: Buffer, providedHeader: string, secret: string): boolean {
  if (!secret || !providedHeader) return false;
  const computed = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(providedHeader, 'utf8');
  const b = Buffer.from(computed, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
