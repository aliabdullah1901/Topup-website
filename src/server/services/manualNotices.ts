import { v4 as uuidv4 } from 'uuid';
import { ManualNoticesModel, isMongooseConnected } from '../db/mongoose.ts';

export type ManualNoticeLevel = 'INFO' | 'DELAY' | 'PAUSED';

export interface ManualNoticeItem {
  id: string;
  title: string;
  message: string;
  level: ManualNoticeLevel;
  packIds?: string[];
  active: boolean;
  updatedAt: string;
}

export interface ManualNoticesConfig {
  enabled: boolean;
  items: ManualNoticeItem[];
  updatedBy: string;
  updatedAt: string;
}

const CACHE_TTL_MS = 60_000;
const SINGLETON_ID = 'default';

let cachedConfig: ManualNoticesConfig | null = null;
let lastLoadedAt = 0;
let loadingPromise: Promise<ManualNoticesConfig> | null = null;

function defaultConfig(): ManualNoticesConfig {
  return {
    enabled: false,
    items: [],
    updatedBy: 'SYSTEM',
    updatedAt: new Date(0).toISOString(),
  };
}

function normalizeStoredItem(raw: any): ManualNoticeItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const title = String(raw.title || '').trim().slice(0, 120);
  const message = String(raw.message || '').trim().slice(0, 500);
  if (!title || !message) return null;
  const level: ManualNoticeLevel =
    raw.level === 'PAUSED' || raw.level === 'DELAY' ? raw.level : 'INFO';
  const packIds: string[] = Array.isArray(raw.packIds)
    ? Array.from(
        new Set<string>(
          raw.packIds
            .map((id: unknown) => String(id || '').trim())
            .filter((id: string) => id.length > 0 && id.length <= 128)
        )
      )
    : [];
  const item: ManualNoticeItem = {
    id: String(raw.id || '').trim() || `notice_${uuidv4().slice(0, 12)}`,
    title,
    message,
    level,
    active: Boolean(raw.active),
    updatedAt:
      typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
        ? raw.updatedAt.trim()
        : new Date().toISOString(),
  };
  if (packIds.length > 0) {
    item.packIds = packIds;
  }
  return item;
}

function normalizeDoc(doc: any): ManualNoticesConfig {
  if (!doc) return defaultConfig();
  const rawItems = Array.isArray(doc.items) ? doc.items : [];
  const items = rawItems
    .map(normalizeStoredItem)
    .filter((x: ManualNoticeItem | null): x is ManualNoticeItem => x !== null)
    .slice(0, 30);
  return {
    enabled: Boolean(doc.enabled),
    items,
    updatedBy: String(doc.updatedBy || 'SYSTEM'),
    updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : new Date().toISOString(),
  };
}

async function loadFromDb(): Promise<ManualNoticesConfig> {
  if (!isMongooseConnected()) {
    return cachedConfig || defaultConfig();
  }
  if (loadingPromise) return loadingPromise;
  loadingPromise = (async () => {
    try {
      const doc = await ManualNoticesModel.findById(SINGLETON_ID).lean();
      const normalized = normalizeDoc(doc);
      cachedConfig = normalized;
      lastLoadedAt = Date.now();
      return normalized;
    } catch (err: any) {
      console.warn('[manual-notices] Failed to read config:', err?.message || err);
      // Keep stale cache briefly so repeated public hits do not hammer MongoDB
      lastLoadedAt = Date.now() - CACHE_TTL_MS + 15_000;
      return cachedConfig || defaultConfig();
    } finally {
      loadingPromise = null;
    }
  })();
  return loadingPromise;
}

/**
 * Returns the cached singleton config (60s TTL) with zero DB scan per hit.
 * Strictly manual — never mutated by API errors or timeouts.
 */
async function getCachedConfig(): Promise<ManualNoticesConfig> {
  if (cachedConfig && Date.now() - lastLoadedAt < CACHE_TTL_MS) {
    return cachedConfig;
  }
  return loadFromDb();
}

export async function getPublicManualNotices(): Promise<{
  enabled: boolean;
  items: ManualNoticeItem[];
  updatedAt: string;
}> {
  const cfg = await getCachedConfig();
  if (!cfg.enabled) {
    return { enabled: false, items: [], updatedAt: cfg.updatedAt };
  }
  return {
    enabled: true,
    items: cfg.items.filter((i) => i.active),
    updatedAt: cfg.updatedAt,
  };
}

export async function getAdminManualNotices(): Promise<ManualNoticesConfig> {
  return loadFromDb();
}

export async function saveAdminManualNotices(
  input: {
    enabled: boolean;
    items: Array<{
      id?: string;
      title: string;
      message: string;
      level: ManualNoticeLevel;
      packIds?: string[];
      active: boolean;
      updatedAt?: string;
    }>;
  },
  actorId: string
): Promise<{ previous: ManualNoticesConfig; next: ManualNoticesConfig }> {
  const previous = await loadFromDb();
  const prevById = new Map(previous.items.map((item) => [item.id, item]));
  const now = new Date().toISOString();

  const seenIds = new Set<string>();
  const normalizedItems: ManualNoticeItem[] = [];

  for (const raw of input.items.slice(0, 30)) {
    const cleanTitle = raw.title.trim().slice(0, 120);
    const cleanMessage = raw.message.trim().slice(0, 500);
    if (!cleanTitle || !cleanMessage) continue;

    let id = raw.id?.trim() || '';
    if (!id || seenIds.has(id)) {
      id = `notice_${uuidv4().slice(0, 12)}`;
    }
    seenIds.add(id);

    const cleanPackIds = Array.isArray(raw.packIds)
      ? Array.from(
          new Set(
            raw.packIds
              .map((p) => String(p || '').trim())
              .filter((p) => p.length > 0 && p.length <= 128)
          )
        )
      : [];

    const prev = prevById.get(id);
    const prevPacks = (prev?.packIds || []).slice().sort().join(',');
    const nextPacks = cleanPackIds.slice().sort().join(',');
    const changed =
      !prev ||
      prev.title !== cleanTitle ||
      prev.message !== cleanMessage ||
      prev.level !== raw.level ||
      prev.active !== Boolean(raw.active) ||
      prevPacks !== nextPacks;

    const item: ManualNoticeItem = {
      id,
      title: cleanTitle,
      message: cleanMessage,
      level: raw.level,
      active: Boolean(raw.active),
      updatedAt: changed ? now : prev.updatedAt,
    };
    if (cleanPackIds.length > 0) {
      item.packIds = cleanPackIds;
    }
    normalizedItems.push(item);
  }

  const next: ManualNoticesConfig = {
    enabled: Boolean(input.enabled),
    items: normalizedItems,
    updatedBy: actorId || 'ADMIN',
    updatedAt: now,
  };

  if (isMongooseConnected()) {
    await ManualNoticesModel.findOneAndUpdate(
      { _id: SINGLETON_ID },
      {
        $set: {
          enabled: next.enabled,
          items: next.items,
          updatedBy: next.updatedBy,
          updatedAt: next.updatedAt,
        },
      },
      { upsert: true, new: true }
    );
  }

  // Immediately refresh in-memory cache so admin updates take effect right away
  cachedConfig = next;
  lastLoadedAt = Date.now();

  return { previous, next };
}

/**
 * Checks the cached manual notices for an active PAUSED notice blocking the given packId.
 * Global PAUSED notices (no packIds) apply to all packs.
 * Returns null if not paused. Zero DB queries per order.
 */
export async function findActivePausedNoticeForPack(packId: string): Promise<ManualNoticeItem | null> {
  const pub = await getPublicManualNotices();
  if (!pub.enabled || pub.items.length === 0) return null;
  for (const item of pub.items) {
    if (!item.active || item.level !== 'PAUSED') continue;
    const isGlobal = !item.packIds || item.packIds.length === 0;
    if (isGlobal || item.packIds!.includes(packId)) {
      return item;
    }
  }
  return null;
}
