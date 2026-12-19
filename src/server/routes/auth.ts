import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { store } from '../db/store.ts';
import {
  clearSessionCookie,
  requireAuth,
  setSessionCookie,
  signSessionToken,
} from '../middleware/auth.ts';
import { logAudit } from '../utils/audit.ts';
import {
  blindIndex,
  hashToken,
  safeDecrypt,
  verifySecret,
} from '../utils/crypto.ts';
import {
  adminLoginSchema,
  customerLoginSchema,
} from '../validation/schemas.ts';

export const authRouter = Router();

const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many login attempts. Please try again later.' },
});

const adminLoginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many admin login attempts. Please try again later.' },
});

authRouter.post('/admin/login', adminLoginRateLimiter, async (req, res) => {
  const parsed = adminLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Username and password are required.' });
    return;
  }

  const { username, password } = parsed.data;
  const uHash = blindIndex(username);
  const admin = await store.findAdminByUsernameHash(uHash);

  if (!admin || !(await verifySecret(password, admin.passwordHash))) {
    res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Invalid admin username or password.' });
    return;
  }

  await logAudit({
    actorType: 'ADMIN',
    actorId: admin.id,
    action: 'ADMIN_LOGIN',
    entityType: 'AdminUser',
    entityId: admin.id,
  });

  const token = signSessionToken(admin.id, 'ADMIN');
  setSessionCookie(req, res, token);
  res.json({
    role: 'ADMIN',
    user: {
      id: admin.id,
      username: safeDecrypt(admin.usernameEnc),
    },
  });
});

authRouter.post('/customer/login', loginRateLimiter, async (req, res) => {
  const parsed = customerLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Enter your phone/email and password.' });
    return;
  }

  const { contact, accessCode, inviteToken } = parsed.data;
  const cIndex = blindIndex(contact);
  const row = await store.findCustomerByBlindIndex(cIndex);

  if (!row || !(await verifySecret(accessCode, row.accessCodeHash))) {
    res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Invalid phone/email or password.' });
    return;
  }

  if (row.status !== 'ACTIVE') {
    res.status(403).json({ error: 'ACCOUNT_BLOCKED', message: 'Your account has been suspended.' });
    return;
  }

  if (!row.inviteVerified) {
    const cleanInvite = (inviteToken || '').trim();
    if (!cleanInvite) {
      res.status(200).json({
        requiresInvite: true,
        message: 'First-time sign in: please enter the invitation code given by the store owner.',
      });
      return;
    }

    const tHash = hashToken(cleanInvite);
    const nowIso = new Date().toISOString();
    if (!row.inviteTokenHash || row.inviteTokenHash !== tHash) {
      res.status(401).json({
        error: 'INVALID_INVITE',
        requiresInvite: true,
        message: 'Invalid invitation code. Please double-check and try again.',
      });
      return;
    }
    if (!row.inviteExpiresAt || row.inviteExpiresAt < nowIso) {
      res.status(401).json({
        error: 'INVITE_EXPIRED',
        requiresInvite: true,
        message: 'This invitation code has expired. Ask the store owner for a new code.',
      });
      return;
    }

    const consumed = await store.consumeCustomerInvite(row.id, tHash);
    if (!consumed) {
      res.status(401).json({
        error: 'INVALID_INVITE',
        requiresInvite: true,
        message: 'Invitation code could not be verified.',
      });
      return;
    }

    await logAudit({
      actorType: 'CUSTOMER',
      actorId: row.id,
      action: 'CUSTOMER_FIRST_SIGNIN_INVITE_VERIFIED',
      entityType: 'Customer',
      entityId: row.id,
    });
  } else {
    await logAudit({
      actorType: 'CUSTOMER',
      actorId: row.id,
      action: 'CUSTOMER_LOGIN',
      entityType: 'Customer',
      entityId: row.id,
    });
  }

  const token = signSessionToken(row.id, 'CUSTOMER');
  setSessionCookie(req, res, token);
  res.json({
    role: 'CUSTOMER',
    user: {
      id: row.id,
      displayName: safeDecrypt(row.displayNameEnc),
      contact: safeDecrypt(row.contactEnc),
      customerType: row.customerType,
      status: row.status,
      walletBalance: row.walletBalance,
      creditLimit: row.creditLimit,
      unpaidLedgerBalance: row.unpaidLedgerBalance,
    },
  });
});

authRouter.post('/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, async (req, res) => {
  const session = req.authSession!;
  if (session.role === 'ADMIN') {
    const admin = await store.findAdminById(session.sub);

    if (!admin) {
      clearSessionCookie(req, res);
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Session invalid.' });
      return;
    }
    res.json({
      role: 'ADMIN',
      user: {
        id: admin.id,
        username: safeDecrypt(admin.usernameEnc),
      },
    });
    return;
  }

  const customer = await store.findCustomerById(session.sub);
  if (!customer) {
    clearSessionCookie(req, res);
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Session invalid.' });
    return;
  }

  if (customer.status !== 'ACTIVE') {
    clearSessionCookie(req, res);
    res.status(403).json({ error: 'ACCOUNT_BLOCKED', message: 'Your account has been suspended.' });
    return;
  }

  res.json({
    role: 'CUSTOMER',
    user: {
      id: customer.id,
      displayName: safeDecrypt(customer.displayNameEnc),
      contact: safeDecrypt(customer.contactEnc),
      customerType: customer.customerType,
      status: customer.status,
      walletBalance: customer.walletBalance,
      creditLimit: customer.creditLimit,
      unpaidLedgerBalance: customer.unpaidLedgerBalance,
    },
  });
});
