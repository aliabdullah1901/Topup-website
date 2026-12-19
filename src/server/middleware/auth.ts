import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { v4 as uuidv4 } from 'uuid';
import { env } from '../config/env.ts';
import { store } from '../db/store.ts';
import { safeDecrypt } from '../utils/crypto.ts';

export const SESSION_COOKIE_NAME = 'topupdesk_session';
const SESSION_MAX_AGE_MS = 1000 * 60 * 60 * 12; // 12 hours

export interface SessionClaims {
  sub: string;
  role: 'ADMIN' | 'CUSTOMER';
  jti: string;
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

export function signSessionToken(sub: string, role: 'ADMIN' | 'CUSTOMER'): string {
  const payload: SessionClaims = { sub, role, jti: uuidv4() };
  return jwt.sign(payload, env.jwtSecret, { expiresIn: '12h' });
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https' || env.nodeEnv === 'production';
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${Math.floor(SESSION_MAX_AGE_MS / 1000)}`,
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
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) {
    return cookieToken;
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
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

export async function requireActiveCustomer(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!req.authSession || req.authSession.role !== 'CUSTOMER') {
    res.status(403).json({ error: 'FORBIDDEN', message: 'Customer privileges required.' });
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
  };
  next();
}
