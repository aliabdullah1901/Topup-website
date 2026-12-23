import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { store } from '../db/store.ts';
import {
  ADMIN_SESSION_MAX_AGE_MS,
  clearDeviceCache,
  clearSessionCookie,
  extractDeviceId,
  markJtiRevokedInCache,
  requireAuth,
  setSessionCookie,
  signSessionToken,
  verifyActiveDevice,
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
  registerDeviceSchema,
} from '../validation/schemas.ts';

export const authRouter = Router();

const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many login attempts. Please try again later.' },
});

const deviceRegisterLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many device activation attempts. Please try again later.' },
});

const adminLoginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many admin login attempts. Please try again later.' },
});

function formatCustomerUser(row: any) {
  return {
    id: row.id,
    displayName: safeDecrypt(row.displayNameEnc),
    contact: safeDecrypt(row.contactEnc),
    customerType: row.customerType,
    status: row.status,
    walletBalance: row.walletBalance,
    creditLimit: row.creditLimit,
    unpaidLedgerBalance: row.unpaidLedgerBalance,
  };
}

authRouter.get('/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, status: 'up', timestamp: new Date().toISOString() });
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
  setSessionCookie(req, res, token, ADMIN_SESSION_MAX_AGE_MS);
  res.json({
    role: 'ADMIN',
    token,
    user: {
      id: admin.id,
      username: safeDecrypt(admin.usernameEnc),
    },
  });
});

// Invitation code gate moved from login -> first-time device registration
authRouter.post('/customer/login', loginRateLimiter, async (req, res) => {
  const parsed = customerLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Enter your phone/email and password.' });
    return;
  }

  const { contact, accessCode } = parsed.data;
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

  const deviceId = extractDeviceId(req);
  const existingDevice = deviceId ? await store.findDeviceForUser(row.id, deviceId) : null;

  await logAudit({
    actorType: 'CUSTOMER',
    actorId: row.id,
    action: 'CUSTOMER_LOGIN',
    entityType: 'Customer',
    entityId: row.id,
    metadata: {
      deviceRegistered: Boolean(existingDevice && existingDevice.status === 'ACTIVE'),
    },
  });

  if (existingDevice && existingDevice.status === 'ACTIVE') {
    await store.touchDeviceLastSeen(row.id, existingDevice.deviceId);
    const token = signSessionToken(row.id, 'CUSTOMER', {
      did: existingDevice.deviceId,
      dtv: existingDevice.tokenVersion,
    });
    setSessionCookie(req, res, token);
    res.json({
      role: 'CUSTOMER',
      token,
      requiresDeviceRegistration: false,
      user: formatCustomerUser(row),
    });
    return;
  }

  // User authenticated normally; now issue a short-lived pending-device session requiring one-time device invite code
  const pendingToken = signSessionToken(row.id, 'CUSTOMER', { pendingDevice: true });
  setSessionCookie(req, res, pendingToken, 30 * 60 * 1000);
  res.json({
    role: 'CUSTOMER',
    token: pendingToken,
    requiresDeviceRegistration: true,
    message: 'Enter your one-time invitation code to activate this device.',
    user: formatCustomerUser(row),
  });
});

// First-time device registration gated by invitation code
authRouter.post('/device/register', deviceRegisterLimiter, requireAuth, async (req, res) => {
  const session = req.authSession!;
  if (session.role !== 'CUSTOMER') {
    res.status(403).json({ error: 'FORBIDDEN', message: 'Only customer accounts can register a device.' });
    return;
  }

  const parsed = registerDeviceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Valid invitation code and device identifier are required.',
    });
    return;
  }

  const customer = await store.findCustomerById(session.sub);
  if (!customer || customer.status !== 'ACTIVE') {
    clearSessionCookie(req, res);
    res.status(403).json({ error: 'ACCOUNT_BLOCKED', message: 'Account is unavailable or suspended.' });
    return;
  }

  const { inviteCode, deviceId, deviceLabel } = parsed.data;
  const codeHash = hashToken(inviteCode.trim());
  const result = await store.registerDeviceWithInvite({
    userId: customer.id,
    deviceId,
    deviceLabel: deviceLabel || 'Browser Device',
    codeHash,
  });

  if (!result.ok) {
    res.status(403).json({
      error: result.code,
      message: result.message,
    });
    return;
  }

  clearDeviceCache(customer.id, result.device.deviceId);

  const token = signSessionToken(customer.id, 'CUSTOMER', {
    did: result.device.deviceId,
    dtv: result.device.tokenVersion,
  });
  setSessionCookie(req, res, token);

  res.json({
    ok: true,
    alreadyRegistered: result.alreadyRegistered,
    role: 'CUSTOMER',
    token,
    requiresDeviceRegistration: false,
    user: formatCustomerUser(customer),
  });
});

authRouter.post('/logout', requireAuth, async (req, res) => {
  const session = req.authSession;
  if (session?.jti) {
    markJtiRevokedInCache(session.jti);
    const ttlMs =
      session.role === 'ADMIN'
        ? ADMIN_SESSION_MAX_AGE_MS + 60 * 60 * 1000
        : 13 * 60 * 60 * 1000;
    await store.revokeSessionJti(session.jti, session.sub, session.did || null, 'LOGOUT', ttlMs).catch(() => null);
  }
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

  if (session.pendingDevice || !session.did) {
    res.json({
      role: 'CUSTOMER',
      requiresDeviceRegistration: true,
      user: formatCustomerUser(customer),
    });
    return;
  }

  const deviceActive = await verifyActiveDevice(customer.id, session.did, session.dtv);
  if (!deviceActive) {
    clearSessionCookie(req, res);
    res.status(403).json({
      error: 'DEVICE_NOT_REGISTERED',
      message: 'This device is not registered or has been removed by admin.',
    });
    return;
  }

  res.json({
    role: 'CUSTOMER',
    requiresDeviceRegistration: false,
    user: formatCustomerUser(customer),
  });
});
