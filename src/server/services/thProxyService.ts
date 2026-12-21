import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { v4 as uuidv4 } from 'uuid';
import { env, getProviderKeys, getWebshareConfig } from '../config/env.ts';
import { isMongooseConnected, ManualOrderQueueModel, ThProxyStateModel } from '../db/mongoose.ts';
import { encrypt, safeDecrypt } from '../utils/crypto.ts';

export type ThProxyStatus = 'PENDING_PROXY' | 'ACTIVE' | 'NEEDS_WHITELIST' | 'DEGRADED_NO_PROXY';

export interface ProxyCredentials {
  ip: string;
  port: number;
  username: string;
  password: string;
}

export interface ThProxyPublicStatus {
  status: ThProxyStatus;
  activeIp: string | null;
  whitelistedIp: string | null;
  detectedIp: string | null;
  failCount: number;
  ipRejectCount: number;
  lastRotatedAt: string | null;
  lastProbedAt: string | null;
  lastWhitelistUpdatedAt: string | null;
  lastErrorCode: string | null;
  alertMessage: string | null;
  history: Array<{ ip: string; rotatedAt: string; reason: string }>;
  webshareConfigured: boolean;
  probeTtlMs: number;
}

export interface ProxyJsonResponse {
  status: number;
  data: any;
  transportError?: boolean;
  errorCode?: string;
}

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB safety cap
const IP_REJECT_GRACE_MS = 90_000;
const FAILOVER_THRESHOLD = 3;

// Bounded LRU + TTL cache (no unbounded memory growth)
export class BoundedCache<T> {
  private map = new Map<string, { value: T; expiresAt: number }>();
  private readonly maxEntries: number;

  constructor(maxEntries = 200) {
    this.maxEntries = maxEntries;
  }

  get(key: string): T | null {
    const entry = this.map.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return null;
    }
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number): void {
    if (this.map.has(key)) this.map.delete(key);
    while (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) this.map.delete(oldestKey);
      else break;
    }
    this.map.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

// Reusable bounded concurrency limiter (semaphore)
let activeJobs = 0;
const waitQueue: Array<() => void> = [];
export async function withConcurrencyLimit<T>(fn: () => Promise<T>, limit = env.maxConcurrentJobs): Promise<T> {
  const max = Math.max(1, limit);
  if (activeJobs >= max) {
    await new Promise<void>((resolve) => waitQueue.push(resolve));
  }
  activeJobs += 1;
  try {
    return await fn();
  } finally {
    activeJobs -= 1;
    const next = waitQueue.shift();
    if (next) next();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Reusable retry-on-null/empty helper (capped at 1-2 retries, gentle backoff: 1s, 2.5s)
export async function withRetryNull<T>(
  fn: () => Promise<T | null | undefined>,
  maxRetries = 2,
  label = 'operation'
): Promise<T | null> {
  const retries = Math.min(Math.max(Math.floor(maxRetries), 0), 2);
  const delays = [1000, 2500];
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const result = await fn();
      if (result !== null && result !== undefined) {
        if (Array.isArray(result) && result.length === 0) {
          // Empty array treated as retryable miss
        } else {
          return result;
        }
      }
    } catch (err: any) {
      if (attempt === retries) {
        console.warn(`[th-proxy] ${label} failed after ${attempt + 1} attempts:`, err?.code || err?.message || 'ERR');
      }
    }
    if (attempt < retries) {
      await sleep(delays[attempt] ?? 2500);
    }
  }
  return null;
}

// Reused HttpsProxyAgent singleton (destroyed cleanly on proxy change)
let cachedAgent: HttpsProxyAgent<string> | null = null;
let cachedAgentFingerprint: string | null = null;
const decryptedProxyCache = new BoundedCache<{ creds: ProxyCredentials; status: ThProxyStatus; whitelistedIp: string | null; detectedIp: string | null; ipRejectCount: number; firstIpRejectAt: string | null }>(1);
const probeCache = new BoundedCache<{ ip: string | null; ok: boolean; errorCode?: string }>(1);

function destroyCurrentAgent(): void {
  if (cachedAgent) {
    try {
      cachedAgent.destroy();
    } catch {
      // ignore destroy errors
    }
    cachedAgent = null;
    cachedAgentFingerprint = null;
  }
}

function getProxyAgent(creds: ProxyCredentials): HttpsProxyAgent<string> {
  const fingerprint = crypto
    .createHash('sha256')
    .update(`${creds.ip}:${creds.port}:${creds.username}:${creds.password}`)
    .digest('hex')
    .slice(0, 16);

  if (cachedAgent && cachedAgentFingerprint === fingerprint) {
    return cachedAgent;
  }

  destroyCurrentAgent();
  const proxyUrl = `http://${encodeURIComponent(creds.username)}:${encodeURIComponent(creds.password)}@${creds.ip}:${creds.port}`;
  cachedAgent = new HttpsProxyAgent(proxyUrl, {
    keepAlive: true,
    maxSockets: 10,
    maxFreeSockets: 4,
    timeout: 10_000,
  });
  cachedAgentFingerprint = fingerprint;
  return cachedAgent;
}

function decryptCreds(encryptedCreds: string | null | undefined): ProxyCredentials | null {
  if (!encryptedCreds) return null;
  try {
    const raw = safeDecrypt(encryptedCreds);
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.ip === 'string' &&
      Number.isFinite(Number(parsed.port)) &&
      typeof parsed.username === 'string' &&
      typeof parsed.password === 'string'
    ) {
      return {
        ip: parsed.ip.trim(),
        port: Number(parsed.port),
        username: parsed.username,
        password: parsed.password,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function encryptCreds(creds: ProxyCredentials): string {
  return encrypt(JSON.stringify(creds));
}

function isIpNotAllowedError(status: number, data: any): boolean {
  if (status !== 403) return false;
  const text = `${data?.error || ''} ${data?.code || ''} ${data?.message || ''}`.toUpperCase();
  return (
    text.includes('IP_NOT_ALLOWED') ||
    text.includes('IP NOT ALLOWED') ||
    text.includes('WHITELIST') ||
    text.includes('UNAUTHORIZED_IP') ||
    text.includes('FORBIDDEN_IP') ||
    status === 403
  );
}

function isTransportFailureCode(code: string | undefined): boolean {
  if (!code) return false;
  return (
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'EPIPE' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'PROXY_ERROR' ||
    code === 'TIMEOUT' ||
    code === 'ABORT'
  );
}

async function requestViaProxyJson(
  urlStr: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  },
  creds: ProxyCredentials,
  timeoutMs = 10_000
): Promise<ProxyJsonResponse> {
  return withConcurrencyLimit(
    () =>
      new Promise<ProxyJsonResponse>((resolve) => {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(urlStr);
        } catch {
          resolve({ status: 0, data: { error: 'INVALID_URL' }, transportError: false, errorCode: 'INVALID_URL' });
          return;
        }

        const isHttps = parsedUrl.protocol === 'https:';
        const transport = isHttps ? https : http;
        const agent = getProxyAgent(creds);
        const bodyBuf = options.body ? Buffer.from(options.body, 'utf8') : null;
        const headers: Record<string, string | number> = {
          ...(options.headers || {}),
        };
        if (bodyBuf && headers['Content-Length'] === undefined) {
          headers['Content-Length'] = bodyBuf.byteLength;
        }

        let settled = false;
        const done = (result: ProxyJsonResponse) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(result);
        };

        const req = transport.request(
          {
            protocol: parsedUrl.protocol,
            hostname: parsedUrl.hostname,
            port: parsedUrl.port ? Number(parsedUrl.port) : isHttps ? 443 : 80,
            path: `${parsedUrl.pathname}${parsedUrl.search}`,
            method: (options.method || 'GET').toUpperCase(),
            headers,
            agent: agent as any,
            timeout: timeoutMs,
          },
          (res) => {
            const chunks: Buffer[] = [];
            let totalBytes = 0;

            res.on('data', (chunk: Buffer) => {
              totalBytes += chunk.length;
              if (totalBytes > MAX_RESPONSE_BYTES) {
                req.destroy(new Error('RESPONSE_TOO_LARGE'));
                return;
              }
              chunks.push(chunk);
            });

            res.on('end', () => {
              const raw = Buffer.concat(chunks).toString('utf8');
              let data: any = null;
              try {
                data = raw ? JSON.parse(raw) : null;
              } catch {
                data = { rawText: raw.slice(0, 300) };
              }
              const status = res.statusCode || 0;
              const isGatewayErr = status === 502 || status === 503 || status === 504;
              done({
                status,
                data,
                transportError: isGatewayErr,
                errorCode: isGatewayErr ? `HTTP_${status}` : undefined,
              });
            });

            res.on('error', (err: any) => {
              done({
                status: 0,
                data: { error: 'PROXY_STREAM_ERROR' },
                transportError: true,
                errorCode: err?.code || 'PROXY_ERROR',
              });
            });
          }
        );

        const timer = setTimeout(() => {
          req.destroy(Object.assign(new Error('TIMEOUT'), { code: 'ETIMEDOUT' }));
        }, timeoutMs);

        req.on('timeout', () => {
          req.destroy(Object.assign(new Error('TIMEOUT'), { code: 'ETIMEDOUT' }));
        });

        req.on('error', (err: any) => {
          const code = err?.code || (String(err?.message || '').includes('TIMEOUT') ? 'ETIMEDOUT' : 'PROXY_ERROR');
          done({
            status: 0,
            data: { error: `Proxy transport error (${code})` },
            transportError: true,
            errorCode: code,
          });
        });

        if (bodyBuf) {
          req.write(bodyBuf);
        }
        req.end();
      })
  );
}

// Fetch Webshare static direct proxy list (NEVER uses rotating endpoints)
async function fetchWebshareStaticProxies(): Promise<ProxyCredentials[] | null> {
  const cfg = getWebshareConfig();
  if (!cfg.apiKey) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(cfg.apiUrl, {
      method: 'GET',
      headers: {
        Authorization: `Token ${cfg.apiKey}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const list: any[] = Array.isArray(data?.results) ? data.results : Array.isArray(data) ? data : [];
    const valid: ProxyCredentials[] = [];
    for (const row of list) {
      const ip = String(row.proxy_address || row.ip || '').trim();
      const port = Number(row.port);
      const username = String(row.username || '');
      const password = String(row.password || '');
      const isValid = row.valid !== false && row.status !== 'invalid';
      if (!ip || !Number.isFinite(port) || port <= 0 || !username || !password || !isValid) continue;
      valid.push({ ip, port, username, password });
    }
    return valid.length > 0 ? valid : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function getStateDoc(): Promise<any | null> {
  if (!isMongooseConnected()) return null;
  return (await ThProxyStateModel.findById('TH_GAMER').lean()) as any;
}

async function saveInitialProxy(creds: ProxyCredentials, reason: string, status: ThProxyStatus = 'NEEDS_WHITELIST'): Promise<void> {
  const now = new Date().toISOString();
  await ThProxyStateModel.findOneAndUpdate(
    { _id: 'TH_GAMER' },
    {
      $set: {
        status,
        ip: creds.ip,
        detectedIp: creds.ip,
        encryptedCreds: encryptCreds(creds),
        failCount: 0,
        ipRejectCount: 0,
        firstIpRejectAt: null,
        lastRotatedAt: now,
        lastErrorCode: null,
        alertMessage:
          status === 'NEEDS_WHITELIST'
            ? `Whitelist IP ${creds.ip} in TH Gamers before sending orders.`
            : null,
        updatedAt: now,
      },
      $push: {
        history: {
          $each: [{ ip: creds.ip, rotatedAt: now, reason }],
          $slice: -10,
        },
      },
    },
    { upsert: true, returnDocument: 'after' }
  );
  decryptedProxyCache.clear();
  probeCache.clear();
  destroyCurrentAgent();
}

export async function bootstrapOnStartup(): Promise<void> {
  if (!isMongooseConnected()) return;
  try {
    const existing = await getStateDoc();
    if (existing && existing.ip && existing.encryptedCreds) {
      const creds = decryptCreds(existing.encryptedCreds);
      if (creds) {
        console.log(`[th-proxy] Active static proxy loaded (IP: ${creds.ip}, status: ${existing.status})`);
        return;
      }
    }

    const cfg = getWebshareConfig();
    if (!cfg.apiKey) {
      await ThProxyStateModel.findOneAndUpdate(
        { _id: 'TH_GAMER' },
        {
          $set: {
            status: 'PENDING_PROXY',
            alertMessage: 'WEBSHARE_API_KEY is not configured. TH Gamers proxy pending; Ragner & GORIB remain direct.',
            updatedAt: new Date().toISOString(),
          },
        },
        { upsert: true }
      );
      console.warn('[th-proxy] WEBSHARE_API_KEY unset; TH Gamers set to PENDING_PROXY (Ragner & GORIB unaffected).');
      return;
    }

    const proxies = await withRetryNull(fetchWebshareStaticProxies, cfg.retryAttempts, 'bootstrap-webshare-list');
    if (!proxies || proxies.length === 0) {
      await ThProxyStateModel.findOneAndUpdate(
        { _id: 'TH_GAMER' },
        {
          $set: {
            status: 'PENDING_PROXY',
            lastErrorCode: 'WEBSHARE_EMPTY',
            alertMessage: 'Could not load a valid static proxy from Webshare. Retry via admin panel.',
            updatedAt: new Date().toISOString(),
          },
        },
        { upsert: true }
      );
      console.warn('[th-proxy] No valid Webshare proxy found on startup; TH Gamers set to PENDING_PROXY.');
      return;
    }

    await saveInitialProxy(proxies[0], 'startup_bootstrap', 'NEEDS_WHITELIST');
    console.log(`[th-proxy] Bootstrapped static proxy IP ${proxies[0].ip} (whitelist in TH Gamers required).`);
  } catch (err: any) {
    console.warn('[th-proxy] Startup bootstrap skipped safely:', err?.message || 'ERR');
  }
}

async function getActiveProxyContext(): Promise<{
  creds: ProxyCredentials;
  status: ThProxyStatus;
  whitelistedIp: string | null;
  detectedIp: string | null;
  ipRejectCount: number;
  firstIpRejectAt: string | null;
} | null> {
  const cached = decryptedProxyCache.get('active');
  if (cached) return cached;

  const doc = await getStateDoc();
  if (!doc || !doc.encryptedCreds) return null;
  const creds = decryptCreds(doc.encryptedCreds);
  if (!creds) return null;

  const ctx = {
    creds,
    status: (doc.status || 'PENDING_PROXY') as ThProxyStatus,
    whitelistedIp: doc.whitelistedIp || null,
    detectedIp: doc.detectedIp || null,
    ipRejectCount: Number(doc.ipRejectCount || 0),
    firstIpRejectAt: doc.firstIpRejectAt || null,
  };
  decryptedProxyCache.set('active', ctx, 15_000);
  return ctx;
}

export async function probeActiveProxyIp(force = false): Promise<{
  ok: boolean;
  ip: string | null;
  drifted: boolean;
  status: ThProxyStatus;
  errorCode?: string;
}> {
  const cfg = getWebshareConfig();
  const ctx = await getActiveProxyContext();
  if (!ctx) {
    return { ok: false, ip: null, drifted: false, status: 'PENDING_PROXY', errorCode: 'NO_ACTIVE_PROXY' };
  }

  if (!force) {
    const cached = probeCache.get('egress');
    if (cached) {
      const drifted = Boolean(cached.ip && ctx.whitelistedIp && cached.ip !== ctx.whitelistedIp);
      return {
        ok: cached.ok && !drifted,
        ip: cached.ip,
        drifted,
        status: drifted ? 'NEEDS_WHITELIST' : ctx.status,
        errorCode: cached.errorCode,
      };
    }
  }

  const res = await requestViaProxyJson(
    cfg.ipProbeUrl,
    { method: 'GET', headers: { Accept: 'application/json' } },
    ctx.creds,
    5_000
  );

  const now = new Date().toISOString();
  let observedIp: string | null = null;
  if (res.status >= 200 && res.status < 300) {
    if (typeof res.data?.ip === 'string') observedIp = res.data.ip.trim();
    else if (typeof res.data?.rawText === 'string') {
      const trimmed = res.data.rawText.trim();
      if (/^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-fA-F:]+$/.test(trimmed)) observedIp = trimmed;
    }
  }

  if (!observedIp) {
    probeCache.set('egress', { ip: null, ok: false, errorCode: res.errorCode || `HTTP_${res.status}` }, 5_000);
    return {
      ok: false,
      ip: null,
      drifted: false,
      status: ctx.status,
      errorCode: res.errorCode || `HTTP_${res.status}`,
    };
  }

  probeCache.set('egress', { ip: observedIp, ok: true }, cfg.probeTtlMs);
  const drifted = !ctx.whitelistedIp || observedIp !== ctx.whitelistedIp || observedIp !== ctx.creds.ip;

  if (isMongooseConnected()) {
    const update: Record<string, any> = {
      detectedIp: observedIp,
      lastProbedAt: now,
      updatedAt: now,
    };
    if (drifted && ctx.status === 'ACTIVE') {
      update.status = 'NEEDS_WHITELIST';
      update.alertMessage = `Detected outbound IP ${observedIp} differs from whitelisted IP ${ctx.whitelistedIp || 'unset'}. Update TH Gamers whitelist.`;
      decryptedProxyCache.clear();
    }
    await ThProxyStateModel.updateOne({ _id: 'TH_GAMER' }, { $set: update });
  }

  return {
    ok: !drifted,
    ip: observedIp,
    drifted,
    status: drifted ? 'NEEDS_WHITELIST' : ctx.status,
  };
}

async function acquireRotationLock(ttlMs = 30_000): Promise<boolean> {
  if (!isMongooseConnected()) return false;
  const nowMs = Date.now();
  const locked = await ThProxyStateModel.findOneAndUpdate(
    { _id: 'TH_GAMER', $or: [{ rotationLockUntil: { $lt: nowMs } }, { rotationLockUntil: { $exists: false } }] },
    { $set: { rotationLockUntil: nowMs + ttlMs } },
    { upsert: true, returnDocument: 'after' }
  );
  return Boolean(locked);
}

async function releaseRotationLock(): Promise<void> {
  if (!isMongooseConnected()) return;
  await ThProxyStateModel.updateOne({ _id: 'TH_GAMER' }, { $set: { rotationLockUntil: 0 } });
}

export async function rotateProxyInternal(reason: string, forceManual = false): Promise<{
  ok: boolean;
  newIp: string | null;
  status: ThProxyStatus;
  message: string;
}> {
  if (!isMongooseConnected()) {
    return { ok: false, newIp: null, status: 'PENDING_PROXY', message: 'Database unavailable.' };
  }

  const lockAcquired = await acquireRotationLock(30_000);
  if (!lockAcquired) {
    return { ok: false, newIp: null, status: 'PENDING_PROXY', message: 'Proxy rotation already in progress.' };
  }

  try {
    const cfg = getWebshareConfig();
    if (!cfg.apiKey) {
      return { ok: false, newIp: null, status: 'PENDING_PROXY', message: 'WEBSHARE_API_KEY is not configured.' };
    }

    const existing = await getStateDoc();
    const currentIp = existing?.ip || null;
    const recentIps = new Set<string>(
      Array.isArray(existing?.history) ? existing.history.slice(-5).map((h: any) => String(h.ip)) : []
    );
    if (currentIp) recentIps.add(currentIp);

    const proxies = await withRetryNull(fetchWebshareStaticProxies, cfg.retryAttempts, 'rotate-webshare-list');
    if (!proxies || proxies.length === 0) {
      await ThProxyStateModel.updateOne(
        { _id: 'TH_GAMER' },
        {
          $set: {
            status: 'DEGRADED_NO_PROXY',
            lastErrorCode: 'WEBSHARE_EMPTY',
            alertMessage: 'No healthy Webshare static proxy available. TH Gamers orders will fail over or queue manually.',
            updatedAt: new Date().toISOString(),
          },
        }
      );
      decryptedProxyCache.clear();
      return {
        ok: false,
        newIp: null,
        status: 'DEGRADED_NO_PROXY',
        message: 'No valid Webshare static proxies returned.',
      };
    }

    // Prefer an unused IP not in recent history, otherwise pick another IP different from current
    const candidate =
      proxies.find((p) => !recentIps.has(p.ip)) ||
      proxies.find((p) => p.ip !== currentIp) ||
      (forceManual ? proxies[0] : null);

    if (!candidate) {
      await ThProxyStateModel.updateOne(
        { _id: 'TH_GAMER' },
        {
          $set: {
            status: 'DEGRADED_NO_PROXY',
            lastErrorCode: 'NO_ALTERNATE_PROXY',
            alertMessage: 'All Webshare proxies were exhausted. Add proxies or recover manually.',
            updatedAt: new Date().toISOString(),
          },
        }
      );
      decryptedProxyCache.clear();
      return {
        ok: false,
        newIp: null,
        status: 'DEGRADED_NO_PROXY',
        message: 'No alternate static proxy available in Webshare pool.',
      };
    }

    await saveInitialProxy(candidate, reason, 'NEEDS_WHITELIST');
    console.log(`[th-proxy] Rotated static proxy to IP ${candidate.ip} (reason: ${reason}). Whitelist required.`);
    return {
      ok: true,
      newIp: candidate.ip,
      status: 'NEEDS_WHITELIST',
      message: `Rotated to IP ${candidate.ip}. Whitelist this IP in TH Gamers and confirm below.`,
    };
  } finally {
    await releaseRotationLock();
  }
}

export async function confirmWhitelistedIp(ip: string, adminId: string): Promise<ThProxyPublicStatus> {
  const cleanIp = ip.trim();
  const now = new Date().toISOString();
  await ThProxyStateModel.findOneAndUpdate(
    { _id: 'TH_GAMER' },
    {
      $set: {
        whitelistedIp: cleanIp,
        status: 'ACTIVE',
        failCount: 0,
        ipRejectCount: 0,
        firstIpRejectAt: null,
        lastWhitelistUpdatedAt: now,
        lastErrorCode: null,
        alertMessage: null,
        updatedAt: now,
      },
    },
    { upsert: true, returnDocument: 'after' }
  );
  decryptedProxyCache.clear();
  probeCache.clear();
  console.log(`[th-proxy] Admin ${adminId} confirmed whitelisted IP ${cleanIp}.`);
  return getPublicStatus();
}

export async function getPublicStatus(): Promise<ThProxyPublicStatus> {
  const cfg = getWebshareConfig();
  const doc = await getStateDoc();
  if (!doc) {
    return {
      status: 'PENDING_PROXY',
      activeIp: null,
      whitelistedIp: null,
      detectedIp: null,
      failCount: 0,
      ipRejectCount: 0,
      lastRotatedAt: null,
      lastProbedAt: null,
      lastWhitelistUpdatedAt: null,
      lastErrorCode: null,
      alertMessage: cfg.apiKey
        ? 'No active proxy initialized yet.'
        : 'WEBSHARE_API_KEY is not configured.',
      history: [],
      webshareConfigured: Boolean(cfg.apiKey),
      probeTtlMs: cfg.probeTtlMs,
    };
  }
  return {
    status: (doc.status || 'PENDING_PROXY') as ThProxyStatus,
    activeIp: doc.ip || null,
    whitelistedIp: doc.whitelistedIp || null,
    detectedIp: doc.detectedIp || null,
    failCount: Number(doc.failCount || 0),
    ipRejectCount: Number(doc.ipRejectCount || 0),
    lastRotatedAt: doc.lastRotatedAt || null,
    lastProbedAt: doc.lastProbedAt || null,
    lastWhitelistUpdatedAt: doc.lastWhitelistUpdatedAt || null,
    lastErrorCode: doc.lastErrorCode || null,
    alertMessage: doc.alertMessage || null,
    history: Array.isArray(doc.history)
      ? doc.history.slice(-10).map((h: any) => ({
          ip: String(h.ip),
          rotatedAt: String(h.rotatedAt),
          reason: String(h.reason || ''),
        }))
      : [],
    webshareConfigured: Boolean(cfg.apiKey),
    probeTtlMs: cfg.probeTtlMs,
  };
}

export async function testThBalanceThroughProxy(): Promise<{
  ok: boolean;
  balanceUsd: number | null;
  detectedIp: string | null;
  status: number;
  message: string;
}> {
  const keys = getProviderKeys();
  if (!keys.thApiKey) {
    return { ok: false, balanceUsd: null, detectedIp: null, status: 400, message: 'TH_API_KEY is not configured.' };
  }
  const probe = await probeActiveProxyIp(true);
  const res = await thGamersRequestJson(
    '/balance',
    {
      method: 'GET',
      headers: { 'X-API-Key': keys.thApiKey, Accept: 'application/json' },
    },
    10_000,
    { allowWhenNeedsWhitelist: true }
  );
  if (res.status === 200 && res.data?.success) {
    return {
      ok: true,
      balanceUsd: Number(res.data.balanceUsd ?? 0),
      detectedIp: probe.ip,
      status: 200,
      message: `Connected through proxy IP ${probe.ip || 'unknown'}.`,
    };
  }
  return {
    ok: false,
    balanceUsd: null,
    detectedIp: probe.ip,
    status: res.status || 502,
    message: res.data?.error || `TH Gamers proxy test failed (${res.errorCode || `HTTP ${res.status}`}).`,
  };
}

export async function enqueueManualOrderIfNeeded(input: {
  orderId: string;
  orderCode: string;
  idempotencyKey: string;
  reasonCode: string;
}): Promise<void> {
  if (!isMongooseConnected()) return;
  try {
    const doc = await getStateDoc();
    const attemptedIps: string[] = [];
    if (doc?.ip) attemptedIps.push(String(doc.ip));
    if (Array.isArray(doc?.history)) {
      for (const h of doc.history.slice(-5)) {
        const ip = String(h.ip || '');
        if (ip && !attemptedIps.includes(ip)) attemptedIps.push(ip);
      }
    }
    await ManualOrderQueueModel.updateOne(
      { idempotencyKey: input.idempotencyKey },
      {
        $setOnInsert: {
          _id: uuidv4(),
          orderId: input.orderId,
          orderCode: input.orderCode,
          idempotencyKey: input.idempotencyKey,
          provider: 'TH_GAMER',
          reasonCode: input.reasonCode,
          attemptedProxyIps: attemptedIps.slice(0, 10),
          status: 'pending_manual_processing',
          createdAt: new Date().toISOString(),
          resolvedAt: null,
          expiresAt: null,
        },
      },
      { upsert: true }
    );
  } catch {
    // Non-fatal: order table still holds authoritative status
  }
}

/**
 * Proxied HTTP caller STRICTLY for TH Gamers ONLY.
 * Ragner and GORIB must NEVER call this helper.
 */
export async function thGamersRequestJson(
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
  timeoutMs = 15_000,
  flags: { allowWhenNeedsWhitelist?: boolean; isOrderPlacement?: boolean } = {}
): Promise<ProxyJsonResponse> {
  const keys = getProviderKeys();
  const fullUrl = `${keys.thBaseUrl}${path.startsWith('/') ? path : `/${path}`}`;
  const ctx = await getActiveProxyContext();

  if (!ctx) {
    return {
      status: 503,
      data: { error: 'TH_PROXY_UNAVAILABLE', message: 'TH Gamers proxy is not initialized yet.' },
      transportError: true,
      errorCode: 'PENDING_PROXY',
    };
  }

  if (ctx.status === 'DEGRADED_NO_PROXY') {
    return {
      status: 503,
      data: { error: 'TH_PROXY_DEGRADED', message: 'No healthy static proxy available for TH Gamers.' },
      transportError: true,
      errorCode: 'DEGRADED_NO_PROXY',
    };
  }

  // Pre-request minimal IP probe (cached by TH_PROXY_PROBE_TTL_MS)
  if (flags.isOrderPlacement || !flags.allowWhenNeedsWhitelist) {
    const probe = await probeActiveProxyIp(false);
    if (probe.drifted || ctx.status === 'NEEDS_WHITELIST') {
      return {
        status: 403,
        data: {
          error: 'TH_PROXY_NEEDS_WHITELIST',
          message: `TH Gamers proxy IP ${probe.ip || ctx.creds.ip} must be whitelisted before placing orders.`,
        },
        transportError: false,
        errorCode: 'NEEDS_WHITELIST',
      };
    }
    if (!probe.ok && probe.errorCode && isTransportFailureCode(probe.errorCode)) {
      await recordTransportFailure(probe.errorCode);
      return {
        status: 503,
        data: { error: `TH proxy probe failed (${probe.errorCode})` },
        transportError: true,
        errorCode: probe.errorCode,
      };
    }
  }

  const res = await requestViaProxyJson(fullUrl, options, ctx.creds, timeoutMs);

  // Success resets consecutive failure counters
  if (res.status >= 200 && res.status < 300) {
    if (isMongooseConnected()) {
      await ThProxyStateModel.updateOne(
        { _id: 'TH_GAMER', $or: [{ failCount: { $gt: 0 } }, { ipRejectCount: { $gt: 0 } }] },
        { $set: { failCount: 0, ipRejectCount: 0, firstIpRejectAt: null, lastErrorCode: null, updatedAt: new Date().toISOString() } }
      );
      decryptedProxyCache.clear();
    }
    return res;
  }

  // Do NOT auto-rotate on normal business errors (400, 404, 409, 422)
  if (res.status >= 400 && res.status < 500 && res.status !== 403) {
    return res;
  }

  // 403 IP_NOT_ALLOWED: do NOT rotate on first occurrence; hold for whitelisting!
  if (isIpNotAllowedError(res.status, res.data)) {
    const now = new Date();
    const nowIso = now.toISOString();
    const prevFirst = ctx.firstIpRejectAt ? new Date(ctx.firstIpRejectAt).getTime() : 0;
    const withinGrace = prevFirst > 0 && now.getTime() - prevFirst < IP_REJECT_GRACE_MS;
    const nextRejectCount = ctx.ipRejectCount + 1;

    if (isMongooseConnected()) {
      await ThProxyStateModel.updateOne(
        { _id: 'TH_GAMER' },
        {
          $set: {
            status: 'NEEDS_WHITELIST',
            ipRejectCount: nextRejectCount,
            firstIpRejectAt: ctx.firstIpRejectAt || nowIso,
            lastErrorCode: 'IP_NOT_ALLOWED',
            alertMessage: `TH Gamers rejected IP ${ctx.creds.ip} (403). Confirm it is whitelisted.`,
            updatedAt: nowIso,
          },
        }
      );
      decryptedProxyCache.clear();
    }

    // Only rotate after repeated 403s past grace window
    if (nextRejectCount >= FAILOVER_THRESHOLD && !withinGrace && prevFirst > 0) {
      await rotateProxyInternal('repeated_403_ip_not_allowed');
    }
    return res;
  }

  // Transport / gateway failures (502/503/504, timeout, reset, tunnel/auth error)
  if (res.transportError || isTransportFailureCode(res.errorCode)) {
    await recordTransportFailure(res.errorCode || `HTTP_${res.status}`);
  }

  return res;
}

async function recordTransportFailure(code: string): Promise<void> {
  if (!isMongooseConnected()) return;
  const nowIso = new Date().toISOString();
  const updated = (await ThProxyStateModel.findOneAndUpdate(
    { _id: 'TH_GAMER' },
    {
      $inc: { failCount: 1 },
      $set: { lastErrorCode: code, updatedAt: nowIso },
    },
    { returnDocument: 'after' }
  ).lean()) as any;
  decryptedProxyCache.clear();
  if (updated && Number(updated.failCount || 0) >= FAILOVER_THRESHOLD) {
    await rotateProxyInternal(`transport_failure_${code}`);
  }
}

export const thProxyService = {
  bootstrapOnStartup,
  probeActiveProxyIp,
  rotateProxyInternal,
  confirmWhitelistedIp,
  getPublicStatus,
  testThBalanceThroughProxy,
  thGamersRequestJson,
  enqueueManualOrderIfNeeded,
};
