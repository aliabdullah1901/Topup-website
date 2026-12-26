import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { env } from './src/server/config/env.ts';
import { getDbEngine, store } from './src/server/db/store.ts';
import { requireAdmin, requireAuth, verifyCsrfProtection } from './src/server/middleware/auth.ts';
import {
  adminRouter,
  handleGetWalletIntegrity,
  handleResealWalletIntegrity,
  walletResealRateLimiter,
} from './src/server/routes/admin.ts';
import { authRouter } from './src/server/routes/auth.ts';
import { customerRouter } from './src/server/routes/customer.ts';
import { webhooksRouter } from './src/server/routes/webhooks.ts';
import { isMongooseConnected } from './src/server/db/mongoose.ts';
import {
  getAdminDiscordStatus,
  getAdminPushPublicKey,
  removeAdminPushSubscription,
  saveAdminPushSubscription,
  sendTestAdminDiscord,
  sendTestAdminPush,
} from './src/server/services/adminPush.ts';
import {
  getAdminManualNotices,
  getPublicManualNotices,
  saveAdminManualNotices,
} from './src/server/services/manualNotices.ts';
import {
  getApiSpendSummary,
  recordBalanceCheckpoint,
  recordDiffAllocation,
  recordProviderTopUp,
  type ApiSpendProvider,
  type ApiSpendRange,
} from './src/server/services/apiSpend.ts';
import {
  getProviderBalanceHints,
  startPeriodicCatalogSync,
  startPeriodicOrderStatusSync,
} from './src/server/services/providers.ts';
import { getPublicRecentProof, warmProofCacheOnStartup } from './src/server/services/recentProof.ts';
import {
  getPublicDailyStats,
  getPublicDeliveryEtas,
  getPublicGuestOrderLookup,
} from './src/server/services/telemetry.ts';
import { thProxyService } from './src/server/services/thProxyService.ts';
import { logAudit } from './src/server/utils/audit.ts';
import {
  adminPushSubscribeSchema,
  adminPushUnsubscribeSchema,
  apiSpendAllocationSchema,
  apiSpendReconcileSchema,
  apiSpendTopUpSchema,
  manualNoticesUpdateSchema,
} from './src/server/validation/schemas.ts';

const app = express();
app.set('trust proxy', 1);

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    frameguard: false,
  })
);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
  let allowed = false;

  if (!origin) {
    allowed = true;
  } else {
    try {
      const originHost = new URL(origin).host;
      if (host && originHost === host) {
        allowed = true;
      }
    } catch {
      allowed = false;
    }
    if (!allowed && (env.corsOrigins.includes(origin) || origin === env.appUrl)) {
      allowed = true;
    }
  }

  cors({
    origin: allowed ? origin || true : false,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Device-Id'],
  })(req, res, (err) => {
    if (err) {
      res.status(403).json({ error: 'FORBIDDEN_ORIGIN', message: 'Origin not allowed.' });
      return;
    }
    next();
  });
});

// Webhook route must be mounted BEFORE express.json() to preserve raw body for HMAC verification
app.use('/api/v1/webhooks', webhooksRouter);

app.use(express.json({ limit: '3mb' }));
app.use(cookieParser());
app.use('/api/v1', verifyCsrfProtection);

// Public cold-start readiness probe (zero DB/provider dependency)
const healthHandler = (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, status: 'up', timestamp: new Date().toISOString() });
};
app.get('/health', healthHandler);
app.get('/api/v1/health', healthHandler);

const publicRouter = express.Router();

const publicProofLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Please try again shortly.' },
});

publicRouter.get('/recent-proof', publicProofLimiter, async (_req: Request, res: Response) => {
  try {
    const payload = await getPublicRecentProof();
    // Never let CDN/browser edge cache empty cold-start responses
    if (!payload.items || payload.items.length === 0) {
      res.setHeader('Cache-Control', 'no-store');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=120, stale-while-revalidate=300');
    }
    res.json(payload);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ items: [], updatedAt: new Date().toISOString() });
  }
});

const publicNoticesLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Please try again shortly.' },
});

publicRouter.get('/notices', publicNoticesLimiter, async (_req: Request, res: Response) => {
  try {
    const payload = await getPublicManualNotices();
    if (!isMongooseConnected()) {
      res.setHeader('Cache-Control', 'no-store');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=120');
    }
    res.json(payload);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ enabled: false, items: [], updatedAt: new Date().toISOString() });
  }
});

const publicStatsLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Please try again shortly.' },
});

const publicLookupLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many order lookup attempts. Please wait a minute.' },
});

publicRouter.get('/delivery-etas', publicStatsLimiter, async (_req: Request, res: Response) => {
  try {
    const payload = await getPublicDeliveryEtas();
    if (!isMongooseConnected()) {
      res.setHeader('Cache-Control', 'no-store');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=120, s-maxage=300, stale-while-revalidate=600');
    }
    res.json(payload);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ items: [], updatedAt: new Date().toISOString() });
  }
});

publicRouter.get('/daily-stats', publicStatsLimiter, async (_req: Request, res: Response) => {
  try {
    const payload = await getPublicDailyStats();
    if (!isMongooseConnected()) {
      res.setHeader('Cache-Control', 'no-store');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=120, s-maxage=300, stale-while-revalidate=300');
    }
    res.json(payload);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      dayKey: new Date().toISOString().slice(0, 10),
      timezone: 'Asia/Karachi',
      totalCompleted: 0,
      packs: [],
      updatedAt: new Date().toISOString(),
    });
  }
});

publicRouter.get('/orders/lookup', publicLookupLimiter, async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const code = String(req.query.orderCode || req.query.code || '').trim();
  if (!code) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Enter a valid order code.' });
    return;
  }
  try {
    const result = await getPublicGuestOrderLookup(code);
    if (!result) {
      res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'No matching order found for that code.' });
      return;
    }
    res.json({ order: result });
  } catch {
    res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'No matching order found for that code.' });
  }
});

app.use('/api/public', publicRouter);
app.use('/api/v1/public', publicRouter);

// Defensive Cache-Control: no-store isolation for all authenticated/sensitive routes
const noStoreMiddleware = (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  next();
};
app.use('/api/admin', noStoreMiddleware);
app.use('/api/v1/auth', noStoreMiddleware);
app.use('/api/v1/customer', noStoreMiddleware);
app.use('/api/v1/admin', noStoreMiddleware);

// Alias route for /api/auth/register -> delegates to authRouter /register
app.use('/api/auth', noStoreMiddleware, verifyCsrfProtection, (req, res, next) => {
  if (req.path === '/register' && req.method === 'POST') {
    authRouter(req, res, next);
    return;
  }
  next();
});

// Admin alias routes for /api/admin/notices (protected identically to /api/v1/admin/notices)
app.get('/api/admin/notices', requireAuth, requireAdmin, async (_req: Request, res: Response) => {
  const notices = await getAdminManualNotices();
  res.json(notices);
});
app.put('/api/admin/notices', verifyCsrfProtection, requireAuth, requireAdmin, async (req: Request, res: Response) => {
  const admin = req.adminUser!;
  const parsed = manualNoticesUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Invalid manual notices payload.',
    });
    return;
  }
  const { previous, next } = await saveAdminManualNotices(parsed.data, admin.id);
  await logAudit({
    actorType: 'ADMIN',
    actorId: admin.id,
    action: 'MANUAL_NOTICES_UPDATED',
    entityType: 'ManualNotices',
    entityId: 'default',
    metadata: {
      previousEnabled: previous.enabled,
      nextEnabled: next.enabled,
      previousCount: previous.items.length,
      nextCount: next.items.length,
      activeCount: next.items.filter((i) => i.active).length,
      pausedCount: next.items.filter((i) => i.active && i.level === 'PAUSED').length,
    },
  });
  res.json(next);
});

// Admin-only alias routes for /api/admin/push/* (strictly protected identically to /api/v1/admin/push/*)
app.get('/api/admin/push/public-key', requireAuth, requireAdmin, (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getAdminPushPublicKey());
});
app.post(
  '/api/admin/push/subscribe',
  verifyCsrfProtection,
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const admin = req.adminUser!;
    const parsed = adminPushSubscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid push subscription payload.',
      });
      return;
    }
    try {
      const saved = await saveAdminPushSubscription({
        userId: admin.id,
        subscription: parsed.data,
        userAgent: req.get('user-agent') || '',
      });
      res.status(201).json({ ok: true, id: saved.id });
    } catch (err: any) {
      if (err?.message === 'DB_UNAVAILABLE') {
        res.status(503).json({ error: 'DB_UNAVAILABLE', message: 'Database unavailable. Try again.' });
        return;
      }
      throw err;
    }
  }
);
app.delete(
  '/api/admin/push/unsubscribe',
  verifyCsrfProtection,
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const admin = req.adminUser!;
    const parsed = adminPushUnsubscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid push endpoint.',
      });
      return;
    }
    try {
      const removed = await removeAdminPushSubscription(parsed.data.endpoint, admin.id);
      res.json({ ok: true, removed });
    } catch (err: any) {
      if (err?.message === 'DB_UNAVAILABLE') {
        res.status(503).json({ error: 'DB_UNAVAILABLE', message: 'Database unavailable. Try again.' });
        return;
      }
      throw err;
    }
  }
);
app.post(
  '/api/admin/push/test',
  verifyCsrfProtection,
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const admin = req.adminUser!;
    try {
      const result = await sendTestAdminPush(admin.id);
      if (!result.configured) {
        res.status(503).json({
          error: 'PUSH_NOT_CONFIGURED',
          message: result.message || 'VAPID keys are not configured on the server.',
          ...result,
        });
        return;
      }
      res.json({ ok: true, ...result });
    } catch (err: any) {
      if (err?.message === 'DB_UNAVAILABLE') {
        res.status(503).json({ error: 'DB_UNAVAILABLE', message: 'Database unavailable. Try again.' });
        return;
      }
      throw err;
    }
  }
);
app.get('/api/admin/push/discord-status', requireAuth, requireAdmin, (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getAdminDiscordStatus());
});
app.post(
  '/api/admin/push/discord-test',
  verifyCsrfProtection,
  requireAuth,
  requireAdmin,
  async (_req: Request, res: Response) => {
    const result = await sendTestAdminDiscord();
    if (!result.enabled) {
      res.status(503).json({
        ok: false,
        status: null,
        enabled: false,
        delivered: false,
        error: 'DISCORD_NOT_CONFIGURED',
        message: result.message || 'DISCORD_WEBHOOK_URL is not set on the server.',
      });
      return;
    }
    res.json({
      ok: result.ok,
      status: result.status,
      enabled: result.enabled,
      delivered: result.delivered,
      message: result.message,
    });
  }
);

// Admin-only alias routes for /api/admin/api-spend/* (strictly protected identically to /api/v1/admin/api-spend/*)
app.get('/api/admin/api-spend/summary', requireAuth, requireAdmin, async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const rawRange = String(req.query.range || '30d').toLowerCase();
  const range: ApiSpendRange =
    rawRange === 'today' || rawRange === '7d' || rawRange === '30d' || rawRange === 'all'
      ? rawRange
      : '30d';
  const rawProvider = String(req.query.provider || 'ALL').toUpperCase();
  const providerFilter: ApiSpendProvider | 'ALL' =
    rawProvider === 'RAGNER' || rawProvider === 'GORIB' || rawProvider === 'TH_GAMERS'
      ? rawProvider
      : rawProvider === 'TH_GAMER'
        ? 'TH_GAMERS'
        : 'ALL';
  const refreshBalances = req.query.refresh === '1' || req.query.refresh === 'true';
  const liveHints = await getProviderBalanceHints(refreshBalances);
  const summary = await getApiSpendSummary(range, providerFilter, liveHints);
  res.json(summary);
});
app.post(
  '/api/admin/api-spend/reconcile',
  verifyCsrfProtection,
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const admin = req.adminUser!;
    const parsed = apiSpendReconcileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid balance checkpoint payload.',
      });
      return;
    }
    try {
      const entry = await recordBalanceCheckpoint({
        provider: parsed.data.provider,
        actualBalanceUsd: parsed.data.actualBalanceUsd,
        usageCategory: parsed.data.usageCategory ?? null,
        orderRef: parsed.data.orderRef || 'CHECKPOINT',
        note: parsed.data.note || '',
        actorId: admin.id,
      });
      await logAudit({
        actorType: 'ADMIN',
        actorId: admin.id,
        action: 'API_SPEND_RECONCILE',
        entityType: 'ApiSpendLog',
        entityId: entry.id,
        metadata: {
          provider: entry.provider,
          balanceBeforeUsd: entry.balanceBeforeUsd,
          balanceAfterUsd: entry.balanceAfterUsd,
          varianceUsd: entry.varianceUsd,
          usageCategory: entry.usageCategory,
        },
      });
      const liveHints = await getProviderBalanceHints(false);
      const summary = await getApiSpendSummary('30d', 'ALL', liveHints);
      res.status(201).json({ ok: true, entry, summary });
    } catch (err: any) {
      if (err?.message === 'DB_UNAVAILABLE') {
        res.status(503).json({ error: 'DB_UNAVAILABLE', message: 'Database unavailable. Try again.' });
        return;
      }
      throw err;
    }
  }
);
app.post(
  '/api/admin/api-spend/allocation',
  verifyCsrfProtection,
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const admin = req.adminUser!;
    const parsed = apiSpendAllocationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid diff allocation payload.',
      });
      return;
    }
    try {
      const entry = await recordDiffAllocation({
        provider: parsed.data.provider,
        amountUsd: parsed.data.amountUsd,
        usageCategory: parsed.data.usageCategory,
        orderId: parsed.data.orderId ?? null,
        orderRef: parsed.data.orderRef || '',
        note: parsed.data.note,
        checkpointId: parsed.data.checkpointId ?? null,
        actorId: admin.id,
      });
      await logAudit({
        actorType: 'ADMIN',
        actorId: admin.id,
        action: 'API_SPEND_DIFF_ALLOCATION',
        entityType: 'ApiSpendLog',
        entityId: entry.id,
        metadata: {
          provider: entry.provider,
          amountUsd: entry.amountUsd,
          usageCategory: entry.usageCategory,
          orderRef: entry.orderRef,
        },
      });
      const liveHints = await getProviderBalanceHints(false);
      const summary = await getApiSpendSummary('30d', 'ALL', liveHints);
      res.status(201).json({ ok: true, entry, summary });
    } catch (err: any) {
      if (err?.message === 'DB_UNAVAILABLE') {
        res.status(503).json({ error: 'DB_UNAVAILABLE', message: 'Database unavailable. Try again.' });
        return;
      }
      throw err;
    }
  }
);
app.post(
  '/api/admin/api-spend/top-up',
  verifyCsrfProtection,
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const admin = req.adminUser!;
    const parsed = apiSpendTopUpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid USDT top-up payload.',
      });
      return;
    }
    try {
      const result = await recordProviderTopUp({
        provider: parsed.data.provider,
        amountUsd: parsed.data.amountUsd,
        ratePkrPerUsd: parsed.data.ratePkrPerUsd,
        note: parsed.data.note || '',
        actorId: admin.id,
      });
      await logAudit({
        actorType: 'ADMIN',
        actorId: admin.id,
        action: 'API_SPEND_TOP_UP',
        entityType: 'ApiSpendLog',
        entityId: result.entry.id,
        metadata: {
          provider: result.entry.provider,
          amountUsd: result.entry.amountUsd,
          ratePkrPerUsd: result.entry.ratePkrPerUsd,
          balanceBeforeUsd: result.entry.balanceBeforeUsd,
          balanceAfterUsd: result.entry.balanceAfterUsd,
          avgRatePkrPerUsd: result.providerState.avgRatePkrPerUsd,
        },
      });
      const liveHints = await getProviderBalanceHints(false);
      const summary = await getApiSpendSummary('30d', 'ALL', liveHints);
      res.status(201).json({
        ok: true,
        entry: result.entry,
        providerState: result.providerState,
        summary,
      });
    } catch (err: any) {
      if (err?.message === 'DB_UNAVAILABLE') {
        res.status(503).json({ error: 'DB_UNAVAILABLE', message: 'Database unavailable. Try again.' });
        return;
      }
      throw err;
    }
  }
);

app.get(
  '/api/admin/wallets/:customerId/integrity',
  verifyCsrfProtection,
  requireAuth,
  requireAdmin,
  handleGetWalletIntegrity
);
app.post(
  '/api/admin/wallets/:customerId/integrity/re-seal',
  verifyCsrfProtection,
  requireAuth,
  requireAdmin,
  walletResealRateLimiter,
  handleResealWalletIntegrity
);

// Lightweight memory backpressure guard for Render/512MB instances
app.use('/api/v1', (req, res, next) => {
  if (req.path === '/health' || req.path === '/auth/health' || req.path.startsWith('/admin/')) {
    next();
    return;
  }
  const rssMb = process.memoryUsage().rss / (1024 * 1024);
  if (rssMb > env.maxMemoryMb) {
    res.setHeader('Retry-After', '5');
    res.status(503).json({
      error: 'SERVER_BUSY',
      message: 'Server is under heavy memory load. Please retry in a few seconds.',
    });
    return;
  }
  next();
});

app.use('/api/v1/auth', authRouter);
app.use('/api/v1/customer', customerRouter);
app.use('/api/v1/admin', adminRouter);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'NOT_FOUND', message: 'API endpoint not found.' });
});

async function startServer() {
  if (env.mongodbUri) {
    try {
      await store.init();
      await warmProofCacheOnStartup();
      await thProxyService.bootstrapOnStartup();
      startPeriodicCatalogSync();
      startPeriodicOrderStatusSync();
    } catch (err: any) {
      console.warn('[db] Could not connect to MongoDB on startup:', err?.message || err);
    }
  } else {
    console.warn('[db] MONGODB_URI not configured — starting server without live database connection.');
  }

  if (env.nodeEnv !== 'production') {
    const viteReady = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      })
    );
    app.use(async (req, res, next) => {
      try {
        const vite = await viteReady;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[server error]', err.message);
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'An unexpected server error occurred.' });
  });

  app.listen(env.port, '0.0.0.0', () => {
    console.log(`[Candy E Store] Server listening on http://0.0.0.0:${env.port} (${getDbEngine()})`);
  });
}

startServer().catch((err) => {
  console.error('[Candy E Store] Failed to start server:', err);
  process.exit(1);
});
