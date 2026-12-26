import crypto from 'node:crypto';
import { sendNotification, setVapidDetails, type RequestOptions } from 'web-push';
import { env, getDiscordWebhookConfig, getVapidConfig } from '../config/env.ts';
import { AdminPushSubscriptionModel, isMongooseConnected } from '../db/mongoose.ts';

export interface AdminPushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export interface AdminPushSubscriptionInput {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

interface StoredSubscription {
  _id: string;
  userId: string;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  userAgent?: string;
  createdAt: string;
}

const DEFAULT_DEDUPE_MS = 15_000;
const MAX_DEDUPE_ENTRIES = 200;
const recentTags = new Map<string, number>();

let lastVapidSignature = '';
let lastVapidWarning = '';

function ensureVapidConfigured(): { configured: boolean; publicKey: string; error: string | null } {
  const cfg = getVapidConfig();
  if (!cfg.configured) {
    if (cfg.error && cfg.error !== lastVapidWarning) {
      lastVapidWarning = cfg.error;
      console.warn(`[admin-push] ${cfg.error}`);
    }
    return { configured: false, publicKey: '', error: cfg.error };
  }
  const sig = `${cfg.subject}|${cfg.publicKey}|${cfg.privateKey}`;
  if (sig !== lastVapidSignature) {
    try {
      setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
      lastVapidSignature = sig;
      lastVapidWarning = '';
    } catch (err: any) {
      const msg = `Invalid VAPID configuration: ${err?.message || 'check VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT (mailto:...)'}`;
      if (msg !== lastVapidWarning) {
        lastVapidWarning = msg;
        console.warn(`[admin-push] ${msg}`);
      }
      return { configured: false, publicKey: '', error: msg };
    }
  }
  return { configured: true, publicKey: cfg.publicKey, error: null };
}

export function isAdminPushConfigured(): boolean {
  return ensureVapidConfigured().configured;
}

export function getAdminPushPublicKey(): {
  configured: boolean;
  publicKey: string | null;
  message: string | null;
} {
  const status = ensureVapidConfigured();
  return {
    configured: status.configured,
    publicKey: status.configured ? status.publicKey : null,
    message: status.error,
  };
}

function makeSubId(endpoint: string): string {
  return `push_${crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 24)}`;
}

function sanitizeNotificationUrl(raw?: string): string {
  const s = String(raw || '').trim();
  if (s.startsWith('/') && !s.startsWith('//')) {
    return s.slice(0, 240);
  }
  return '/_ops-gate?section=verifications';
}

function shouldSendForTag(tag: string, dedupeMs = DEFAULT_DEDUPE_MS): boolean {
  if (!tag) return true;
  const now = Date.now();
  const prev = recentTags.get(tag);
  if (prev !== undefined && now - prev < dedupeMs) {
    return false;
  }
  if (recentTags.size >= MAX_DEDUPE_ENTRIES) {
    // Prune expired tags first, then oldest entry if still full
    for (const [k, ts] of recentTags.entries()) {
      if (now - ts >= dedupeMs) recentTags.delete(k);
    }
    if (recentTags.size >= MAX_DEDUPE_ENTRIES) {
      const oldestKey = recentTags.keys().next().value;
      if (oldestKey) recentTags.delete(oldestKey);
    }
  }
  recentTags.set(tag, now);
  return true;
}

export function _resetAdminPushDedupeForTests(): void {
  recentTags.clear();
}

export async function saveAdminPushSubscription(input: {
  userId: string;
  subscription: AdminPushSubscriptionInput;
  userAgent?: string;
}): Promise<{ id: string; endpoint: string }> {
  if (!isMongooseConnected()) {
    throw new Error('DB_UNAVAILABLE');
  }
  const now = new Date().toISOString();
  const endpoint = input.subscription.endpoint.trim();
  const id = makeSubId(endpoint);
  const userAgent = String(input.userAgent || '').trim().slice(0, 256);

  await AdminPushSubscriptionModel.findOneAndUpdate(
    { endpoint },
    {
      $set: {
        userId: input.userId,
        endpoint,
        keys: {
          p256dh: input.subscription.keys.p256dh.trim(),
          auth: input.subscription.keys.auth.trim(),
        },
        userAgent,
      },
      $setOnInsert: {
        _id: id,
        createdAt: now,
      },
    },
    { upsert: true, returnDocument: 'after' }
  );

  return { id, endpoint };
}

export async function removeAdminPushSubscription(
  endpoint: string,
  userId?: string
): Promise<boolean> {
  if (!isMongooseConnected()) {
    throw new Error('DB_UNAVAILABLE');
  }
  const filter: Record<string, string> = { endpoint: endpoint.trim() };
  if (userId) {
    filter.userId = userId;
  }
  const res = await AdminPushSubscriptionModel.deleteOne(filter);
  return Boolean(res?.deletedCount && res.deletedCount > 0);
}

export interface SendPushSummary {
  configured: boolean;
  sent: number;
  removed: number;
  failed: number;
  deduped?: boolean;
  message?: string | null;
  discordEnabled?: boolean;
  discordDelivered?: boolean;
}

export interface AdminDiscordStatus {
  enabled: boolean;
  message: string | null;
}

function resolveAdminClickUrl(rawPath?: string): string | null {
  const safePath = sanitizeNotificationUrl(rawPath);
  try {
    const base = new URL(env.appUrl);
    if (base.protocol !== 'https:' && base.protocol !== 'http:') return null;
    return `${base.origin}${safePath}`;
  } catch {
    return null;
  }
}

export function getAdminDiscordStatus(): AdminDiscordStatus {
  const cfg = getDiscordWebhookConfig();
  return {
    enabled: cfg.enabled,
    message: cfg.enabled ? null : cfg.error,
  };
}

export async function sendDiscordNotification(
  payload: AdminPushPayload
): Promise<{ enabled: boolean; delivered: boolean; status: number | null; message: string | null }> {
  const cfg = getDiscordWebhookConfig();
  if (!cfg.enabled) {
    return {
      enabled: false,
      delivered: false,
      status: null,
      message: cfg.error,
    };
  }

  const safeTitle = String(payload.title || 'Admin Alert')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 120);
  const safeBody = String(payload.body || 'New admin alert.')
    .replace(/\r/g, '')
    .trim()
    .slice(0, 400);
  const clickUrl = resolveAdminClickUrl(payload.url);

  const embed: Record<string, unknown> = {
    title: safeTitle || 'Admin Alert',
    description: safeBody || 'New admin alert.',
    color: 0x2563eb,
    timestamp: new Date().toISOString(),
  };
  if (clickUrl) {
    embed.url = clickUrl;
  }

  try {
    const res = await fetch(cfg.webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        embeds: [embed],
      }),
      signal: AbortSignal.timeout(4000),
    });

    if (!res.ok) {
      const retryAfter = res.headers.get('retry-after');
      console.warn(
        `[admin-discord] Delivery failed (HTTP ${res.status}${retryAfter ? `, retry-after=${retryAfter}` : ''})`
      );
      let message = `Discord returned HTTP ${res.status}.`;
      if (res.status === 429) {
        message = retryAfter
          ? `Discord rate limit hit (HTTP 429). Retry after ${retryAfter}s.`
          : 'Discord rate limit hit (HTTP 429). Wait briefly and try again.';
      } else if (res.status === 401 || res.status === 403 || res.status === 404) {
        message = `Discord webhook rejected request (HTTP ${res.status}). Verify DISCORD_WEBHOOK_URL in server env.`;
      }
      return {
        enabled: true,
        delivered: false,
        status: res.status,
        message,
      };
    }

    return {
      enabled: true,
      delivered: true,
      status: res.status,
      message: null,
    };
  } catch (err: any) {
    const reason =
      err?.name === 'TimeoutError' || err?.name === 'AbortError'
        ? 'timeout'
        : 'network_error';
    console.warn(`[admin-discord] Delivery skipped (${reason})`);
    return {
      enabled: true,
      delivered: false,
      status: null,
      message: reason === 'timeout' ? 'Discord webhook timed out.' : 'Unable to reach Discord webhook.',
    };
  }
}

export async function sendTestAdminDiscord(): Promise<{
  ok: boolean;
  enabled: boolean;
  delivered: boolean;
  status: number | null;
  message: string | null;
}> {
  const result = await sendDiscordNotification({
    title: 'Candy E Store · Test Alert',
    body: 'Discord webhook admin alerts are active.',
    url: '/_ops-gate?section=verifications',
    tag: 'admin-discord-test',
  });
  return {
    ok: result.delivered,
    ...result,
  };
}

export async function deliverPushToSubscriptions(
  subs: StoredSubscription[],
  payload: AdminPushPayload,
  deps?: {
    sendFn?: (
      sub: { endpoint: string; keys: { p256dh: string; auth: string } },
      body: string,
      options?: RequestOptions
    ) => Promise<unknown>;
    deleteFn?: (endpoint: string) => Promise<unknown>;
  }
): Promise<Omit<SendPushSummary, 'configured'>> {
  const sendFn =
    deps?.sendFn ||
    ((sub, body, options) => sendNotification(sub, body, options));
  const deleteFn =
    deps?.deleteFn ||
    (async (endpoint: string) => {
      if (isMongooseConnected()) {
        await AdminPushSubscriptionModel.deleteOne({ endpoint });
      }
    });

  const bodyStr = JSON.stringify({
    title: String(payload.title || 'Admin Alert').slice(0, 100),
    body: String(payload.body || '').slice(0, 240),
    url: sanitizeNotificationUrl(payload.url),
    tag: String(payload.tag || 'admin-alert').slice(0, 80),
  });

  let sent = 0;
  let removed = 0;
  let failed = 0;

  await Promise.allSettled(
    subs.map(async (sub) => {
      try {
        await sendFn(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
          },
          bodyStr,
          { TTL: 300, urgency: 'high' }
        );
        sent += 1;
      } catch (err: any) {
        const statusCode = Number(err?.statusCode ?? err?.status ?? 0);
        if (statusCode === 404 || statusCode === 410) {
          removed += 1;
          try {
            await deleteFn(sub.endpoint);
          } catch {
            // Never throw during dead-endpoint cleanup
          }
        } else {
          failed += 1;
          console.warn(
            `[admin-push] Delivery failed (HTTP ${statusCode || 'ERR'}):`,
            err?.message || 'unknown_error'
          );
        }
      }
    })
  );

  return { sent, removed, failed };
}

/**
 * Fire-and-forget admin push helper.
 * Never throws and never blocks order dispatch or database writes.
 */
export async function notifyAdmins(
  payload: AdminPushPayload,
  opts?: { dedupeMs?: number }
): Promise<SendPushSummary> {
  try {
    const tag = String(payload.tag || '').trim();
    if (tag && !shouldSendForTag(tag, opts?.dedupeMs ?? DEFAULT_DEDUPE_MS)) {
      return {
        configured: isAdminPushConfigured(),
        sent: 0,
        removed: 0,
        failed: 0,
        deduped: true,
        discordEnabled: getDiscordWebhookConfig().enabled,
        discordDelivered: false,
      };
    }

    const vapid = ensureVapidConfigured();
    const discordCfg = getDiscordWebhookConfig();

    const webPushTask = (async (): Promise<{ sent: number; removed: number; failed: number }> => {
      if (!vapid.configured || !isMongooseConnected()) {
        return { sent: 0, removed: 0, failed: 0 };
      }
      const subs = (await AdminPushSubscriptionModel.find({})
        .select({ _id: 1, userId: 1, endpoint: 1, keys: 1, createdAt: 1 })
        .lean()) as StoredSubscription[];
      if (subs.length === 0) {
        return { sent: 0, removed: 0, failed: 0 };
      }
      return deliverPushToSubscriptions(subs, payload);
    })();

    const discordTask = discordCfg.enabled
      ? sendDiscordNotification(payload)
      : Promise.resolve({ enabled: false, delivered: false, status: null, message: null });

    const [pushSettled, discordSettled] = await Promise.allSettled([webPushTask, discordTask]);
    const pushSummary =
      pushSettled.status === 'fulfilled'
        ? pushSettled.value
        : { sent: 0, removed: 0, failed: 1 };
    const discordSummary =
      discordSettled.status === 'fulfilled'
        ? discordSettled.value
        : { enabled: discordCfg.enabled, delivered: false };

    return {
      configured: vapid.configured,
      ...pushSummary,
      discordEnabled: discordSummary.enabled,
      discordDelivered: discordSummary.delivered,
    };
  } catch (err: any) {
    console.warn('[admin-push] notifyAdmins skipped:', err?.message || err);
    return { configured: false, sent: 0, removed: 0, failed: 1, discordDelivered: false };
  }
}

export async function sendTestAdminPush(userId: string): Promise<SendPushSummary> {
  const vapid = ensureVapidConfigured();
  if (!vapid.configured) {
    return { configured: false, sent: 0, removed: 0, failed: 0, message: vapid.error };
  }
  if (!isMongooseConnected()) {
    throw new Error('DB_UNAVAILABLE');
  }
  const subs = (await AdminPushSubscriptionModel.find({ userId })
    .select({ _id: 1, userId: 1, endpoint: 1, keys: 1, createdAt: 1 })
    .lean()) as StoredSubscription[];
  if (subs.length === 0) {
    return { configured: true, sent: 0, removed: 0, failed: 0 };
  }
  const summary = await deliverPushToSubscriptions(subs, {
    title: 'Candy E Store · Test Alert',
    body: 'Admin push alerts are active on this device.',
    url: '/_ops-gate?section=verifications',
    tag: `admin-test-${Date.now()}`,
  });
  return { configured: true, ...summary };
}
