import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { v4 as uuidv4 } from 'uuid';
import { env } from '../config/env.ts';
import { store } from '../db/store.ts';
import { BoundedCache } from '../services/thProxyService.ts';
import { safeDecrypt } from '../utils/crypto.ts';

export const SESSION_COOKIE_NAME = 'topupdesk_session';
export const SESSION_MAX_AGE_MS = 1000 * 60 * 60 * 12; // 12 hours (customers)
export const ADMIN_SESSION_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 30; // 30 days (admin only)
const DEVICE_CACHE_TTL_MS = 15_000;

export interface SessionClaims {
  sub: string;
  role: 'ADMIN' | 'CUSTOMER';
  jti: string;
  did?: string; // Bound deviceId
  dtv?: number; // Device tokenVersion for instant revocation
  pendingDevice?: boolean; // Logged in, awaiting first-time device activation code
}

export interface AuthenticatedCustomer {
  id: string;
  displayName: string;
  contact: string;
  customerType: 'REGULAR' | 'NON_REGULAR';
  status: 'ACTIVE' | 'BLOCKED';
  walletBalance: number;
  creditLimit: number;
  unpaidLedgerBalance: number;
  deviceId?: string;
}

export interface AuthenticatedAdmin {
  id: string;
  username: string;
  role: 'ADMIN';
}

declare global {
  namespace Express {
    interface Request {
      authSession?: SessionClaims;
      adminUser?: AuthenticatedAdmin;
      customerUser?: AuthenticatedCustomer;
    }
  }
}

// Bounded caches (prevent unbounded RAM growth under multi-user traffic)
const deviceStatusCache = new BoundedCache<{ status: 'ACTIVE' | 'REVOKED'; tokenVersion: number }>(500);
const revokedJtiCache = new BoundedCache<boolean>(500);

export function clearDeviceCache(userId: string, deviceId?: string): void {
  if (deviceId) {
    deviceStatusCache.delete(`${userId}:${deviceId}`);
    return;
  }
  deviceStatusCache.clear();
}

export function markJtiRevokedInCache(jti: string): void {
  if (jti) revokedJtiCache.set(jti, true, SESSION_MAX_AGE_MS);
}

export function extractDeviceId(req: Request): string {
  const header = req.headers['x-device-id'];
  if (typeof header === 'string' && header.trim().length >= 8) {
    return header.trim().slice(0, 128);
  }
  return '';
}

export function signSessionToken(
  sub: string,
  role: 'ADMIN' | 'CUSTOMER',
  options?: { did?: string; dtv?: number; pendingDevice?: boolean }
): string {
  const payload: SessionClaims = {
    sub,
    role,
    jti: uuidv4(),
    ...(options?.did ? { did: options.did } : {}),
    ...(options?.dtv !== undefined ? { dtv: options.dtv } : {}),
    ...(options?.pendingDevice ? { pendingDevice: true } : {}),
  };
  const expiresIn = options?.pendingDevice ? '30m' : role === 'ADMIN' ? '30d' : '12h';
  return jwt.sign(payload, env.jwtSecret, { expiresIn });
}

export function setSessionCookie(req: Request, res: Response, token: string, maxAgeMs = SESSION_MAX_AGE_MS): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https' || env.nodeEnv === 'production';
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
    'HttpOnly',
  ];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https' || env.nodeEnv === 'production';
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'Max-Age=0', 'HttpOnly'];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function verifyCsrfProtection(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }
  if (req.path.startsWith('/webhooks/')) {
    next();
    return;
  }

  const xRequestedWith = req.headers['x-requested-with'];
  if (xRequestedWith === 'XMLHttpRequest') {
    next();
    return;
  }

  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) {
        next();
        return;
      }
    } catch {
      // invalid origin
    }
  }

  res.status(403).json({ error: 'CSRF_VALIDATION_FAILED', message: 'Invalid request origin or missing header.' });
}

function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer.length > 0) return bearer;
  }
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) {
    return cookieToken;
  }
  return null;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required.' });
    return;
  }
  try {
    const decoded = jwt.verify(token, env.jwtSecret) as SessionClaims;
    if (!decoded?.sub || (decoded.role !== 'ADMIN' && decoded.role !== 'CUSTOMER')) {
      res.status(401).json({ error: 'INVALID_SESSION', message: 'Session is invalid.' });
      return;
    }

    if (decoded.jti) {
      const cachedRevoked = revokedJtiCache.get(decoded.jti);
      if (cachedRevoked) {
        res.status(401).json({ error: 'SESSION_REVOKED', message: 'Session has been revoked.' });
        return;
      }
      const revokedInDb = await store.isSessionJtiRevoked(decoded.jti);
      if (revokedInDb) {
        revokedJtiCache.set(decoded.jti, true, SESSION_MAX_AGE_MS);
        res.status(401).json({ error: 'SESSION_REVOKED', message: 'Session has been revoked.' });
        return;
      }
    }

    req.authSession = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'SESSION_EXPIRED', message: 'Session expired or invalid.' });
  }
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!req.authSession || req.authSession.role !== 'ADMIN') {
    res.status(403).json({ error: 'FORBIDDEN', message: 'Admin privileges required.' });
    return;
  }

  const row = await store.findAdminById(req.authSession.sub);
  if (!row || row.role !== 'ADMIN') {
    res.status(401).json({ error: 'ADMIN_NOT_FOUND', message: 'Admin session is no longer valid.' });
    return;
  }

  req.adminUser = {
    id: row.id,
    username: safeDecrypt(row.usernameEnc),
    role: 'ADMIN',
  };
  next();
}

export async function verifyActiveDevice(
  userId: string,
  deviceId: string | undefined,
  tokenVersion: number | undefined
): Promise<boolean> {
  if (!deviceId) return false;
  const cacheKey = `${userId}:${deviceId}`;
  let state = deviceStatusCache.get(cacheKey);
  if (!state) {
    const dev = await store.findDeviceForUser(userId, deviceId);
    if (!dev) {
      deviceStatusCache.set(cacheKey, { status: 'REVOKED', tokenVersion: 0 }, 5_000);
      return false;
    }
    state = { status: dev.status, tokenVersion: dev.tokenVersion };
    deviceStatusCache.set(cacheKey, state, DEVICE_CACHE_TTL_MS);
  }
  if (state.status !== 'ACTIVE') return false;
  if (tokenVersion !== undefined && state.tokenVersion !== tokenVersion) return false;
  return true;
}

export async function requireActiveCustomer(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!req.authSession || req.authSession.role !== 'CUSTOMER') {
    res.status(403).json({ error: 'FORBIDDEN', message: 'Customer privileges required.' });
    return;
  }

  if (req.authSession.pendingDevice || !req.authSession.did) {
    res.status(403).json({
      error: 'DEVICE_NOT_REGISTERED',
      message: 'Please activate this device with an invitation code first.',
    });
    return;
  }

  const deviceActive = await verifyActiveDevice(
    req.authSession.sub,
    req.authSession.did,
    req.authSession.dtv
  );
  if (!deviceActive) {
    clearSessionCookie(req, res);
    res.status(403).json({
      error: 'DEVICE_NOT_REGISTERED',
      message: 'This device is not registered or has been removed by admin.',
    });
    return;
  }

  const row = await store.findCustomerById(req.authSession.sub);
  if (!row) {
    res.status(401).json({ error: 'CUSTOMER_NOT_FOUND', message: 'Customer account not found.' });
    return;
  }

  if (row.status !== 'ACTIVE') {
    res.status(403).json({ error: 'ACCOUNT_BLOCKED', message: 'Your account has been suspended.' });
    return;
  }

  req.customerUser = {
    id: row.id,
    displayName: safeDecrypt(row.displayNameEnc),
    contact: safeDecrypt(row.contactEnc),
    customerType: row.customerType,
    status: row.status,
    walletBalance: row.walletBalance,
    creditLimit: row.creditLimit,
    unpaidLedgerBalance: row.unpaidLedgerBalance,
    deviceId: req.authSession.did,
  };
  next();
}
