import crypto from 'node:crypto';
import { env, getCodeEncryptionKey } from '../config/env.ts';
import { safeDecrypt } from '../utils/crypto.ts';
import { sanitizeDeliveryCodes } from '../utils/deliveryCodes.ts';

const VAULT_PREFIX = 'cv1:';
const AES_ALGO = 'aes-256-gcm';
const IV_BYTES = 12;

/**
 * Encrypts a single string using dedicated CODE_ENCRYPTION_KEY when configured,
 * falling back to server ENCRYPTION_KEY. Prefixes new payloads with "cv1:"
 * so existing legacy ciphertexts remain decryptable during key transitions.
 */
function encryptWithVaultKey(plaintext: string): string {
  const key = getCodeEncryptionKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(AES_ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VAULT_PREFIX}${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

function decryptWithVaultKey(payload: string): string {
  const stripped = payload.startsWith(VAULT_PREFIX) ? payload.slice(VAULT_PREFIX.length) : payload;
  const parts = stripped.split('.');
  if (parts.length !== 3) {
    throw new Error('MALFORMED_VAULT_PAYLOAD');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const data = Buffer.from(dataB64, 'base64');

  const keysToTry = [getCodeEncryptionKey()];
  if (!keysToTry[0].equals(env.encryptionKey)) {
    keysToTry.push(env.encryptionKey);
  }

  for (const key of keysToTry) {
    try {
      const decipher = crypto.createDecipheriv(AES_ALGO, key, iv);
      decipher.setAuthTag(tag);
      const out = Buffer.concat([decipher.update(data), decipher.final()]);
      return out.toString('utf8');
    } catch {
      // try fallback key
    }
  }
  throw new Error('VAULT_DECRYPT_FAILED');
}

/**
 * Filters out system sentinel markers and encrypts voucher/game codes for at-rest storage.
 * Returns null if no valid codes exist.
 */
export function sealDeliveryCodes(rawCodes: unknown): string | null {
  const clean = sanitizeDeliveryCodes(rawCodes);
  if (clean.length === 0) return null;
  return encryptWithVaultKey(JSON.stringify(clean));
}

/**
 * Decrypts voucher/game codes from either cv1: vault format or legacy AES-GCM format.
 * Never throws; returns [] on unreadable payloads.
 */
export function openDeliveryCodes(encPayload: string | null | undefined): string[] {
  if (!encPayload || typeof encPayload !== 'string') return [];
  try {
    const json = encPayload.startsWith(VAULT_PREFIX)
      ? decryptWithVaultKey(encPayload)
      : safeDecrypt(encPayload);
    if (!json || json.startsWith('[Encrypted')) return [];
    return sanitizeDeliveryCodes(JSON.parse(json));
  } catch {
    return [];
  }
}

/**
 * Masks a single voucher/game code for list views and audit displays.
 * Reveals at most the last 4 characters when the code is longer than 6 chars.
 */
export function maskDeliveryCode(raw: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return '••••';
  if (clean.length <= 6) return '••••••';
  return `${'•'.repeat(Math.min(10, Math.max(4, clean.length - 4)))}${clean.slice(-4)}`;
}

export function maskDeliveryCodes(codes: string[]): string[] {
  return sanitizeDeliveryCodes(codes).map(maskDeliveryCode);
}

/**
 * Redacts known codes and common voucher/secret patterns from diagnostic/log strings
 * so raw codes never enter logs, console output, or error payloads.
 */
export function redactCodesFromText(text: unknown, knownCodes: string[] = []): string {
  let safe = String(text ?? '');
  if (!safe) return '';
  for (const code of knownCodes) {
    const trimmed = String(code || '').trim();
    if (trimmed.length >= 4) {
      safe = safe.split(trimmed).join('[REDACTED_CODE]');
    }
  }
  // Redact obvious JSON fields carrying codes or API secrets
  safe = safe
    .replace(/"(codes|delivery|serials|pin|voucher|api_key|apiKey|secret|password|otp)"\s*:\s*\[[^\]]*\]/gi, '"$1":["[REDACTED]"]')
    .replace(/"(code|pin|voucher|api_key|apiKey|x-api-key|secret|password|otp)"\s*:\s*"[^"]*"/gi, '"$1":"[REDACTED]"')
    .replace(/\b(?:X-API-KEY|X-API-Key|Authorization)\s*[:=]\s*[^\s,;]+/gi, '[REDACTED_AUTH]');
  return safe.slice(0, 600);
}
