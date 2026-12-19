import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { env } from './src/server/config/env.ts';
import { getDbEngine, store } from './src/server/db/store.ts';
import { verifyCsrfProtection } from './src/server/middleware/auth.ts';
import { adminRouter } from './src/server/routes/admin.ts';
import { authRouter } from './src/server/routes/auth.ts';
import { customerRouter } from './src/server/routes/customer.ts';
import { webhooksRouter } from './src/server/routes/webhooks.ts';
import { startPeriodicCatalogSync } from './src/server/services/providers.ts';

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
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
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
      startPeriodicCatalogSync();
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
    console.log(`[TopupDesk] Server listening on http://0.0.0.0:${env.port} (${getDbEngine()})`);
  });
}

startServer().catch((err) => {
  console.error('[TopupDesk] Failed to start server:', err);
  process.exit(1);
});
