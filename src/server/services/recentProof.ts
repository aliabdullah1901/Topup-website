import crypto from 'node:crypto';
import { OrderModel, PackageModel, isMongooseConnected } from '../db/mongoose.ts';
import { safeDecrypt } from '../utils/crypto.ts';

export interface PublicProofEntry {
  id: string;
  maskedPlayerId: string;
  packageLabel: string;
  completedAt: string;
  relativeTime: string;
}

interface InternalProofEntry {
  id: string;
  maskedPlayerId: string;
  packageLabel: string;
  completedAt: string;
}

const MAX_ITEMS = 12;
const CACHE_TTL_MS = 90_000;
const RETRY_ON_ERROR_MS = 15_000;

let proofRing: InternalProofEntry[] = [];
let lastLoadedAt = 0;
let loadingPromise: Promise<void> | null = null;

/**
 * Collapses accidental repeated adjacent words (e.g., "Prime Prime Plus" -> "Prime Plus").
 */
export function dedupeAdjacentWords(label: string): string {
  const clean = String(label || '').trim().replace(/\s+/g, ' ');
  if (!clean) return 'Order Pack';
  const words = clean.split(' ');
  const out: string[] = [];
  for (const w of words) {
    if (out.length === 0 || out[out.length - 1].toLowerCase() !== w.toLowerCase()) {
      out.push(w);
    }
  }
  return out.join(' ');
}

/**
 * Privacy-safe UID masking. Never leaks full Player IDs, emails, phone numbers, or order codes.
 * Safely masks missing, undecryptable, or very short IDs without dropping valid completed orders.
 */
export function maskPlayerId(rawPlayerId: string | null | undefined): string {
  const s = String(rawPlayerId || '').trim();
  if (!s || /\[encrypted/i.test(s) || /key rotated/i.test(s)) {
    return 'Verified';
  }
  if (/^REDEEM[_\s-]*CODE$/i.test(s) || /^NO[_\s-]*UID$/i.test(s) || s.toUpperCase() === 'VOUCHER') {
    return 'Voucher';
  }
  // Never expose anything resembling an email or long alphanumeric secret
  if (s.includes('@')) {
    return 'Member';
  }
  const compact = s.replace(/\s+/g, '');
  if (!compact) {
    return 'Verified';
  }
  if (compact.length === 1) {
    return `${compact[0]}***`;
  }
  if (compact.length <= 4) {
    return `${compact[0]}***${compact.slice(-1)}`;
  }
  if (compact.length <= 7) {
    return `${compact.slice(0, 2)}***${compact.slice(-2)}`;
  }
  return `${compact.slice(0, 4)}***${compact.slice(-3)}`;
}

export function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 'recently';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return '30d+ ago';
}

function makeAnonId(seed: string): string {
  return crypto.createHash('sha256').update(seed).digest('hex').slice(0, 10);
}

/**
 * Pushes a freshly completed order directly into the in-memory ring buffer.
 * Zero DB scan needed on completion.
 */
export function recordCompletedOrderProof(input: {
  orderId: string;
  packageName: string;
  playerId?: string | null;
  playerIdEnc?: string | null;
  completedAt: string;
  visibilityMode?: string | null;
}): void {
  try {
    if (input.visibilityMode === 'ADMIN_ONLY_TEMP') return;
    const rawId = input.playerId ?? (input.playerIdEnc ? safeDecrypt(input.playerIdEnc) : '');
    const id = makeAnonId(`proof:${input.orderId}`);
    const entry: InternalProofEntry = {
      id,
      maskedPlayerId: maskPlayerId(rawId),
      packageLabel: dedupeAdjacentWords(input.packageName || 'Top-Up Pack').slice(0, 48),
      completedAt: input.completedAt || new Date().toISOString(),
    };
    const filtered = proofRing.filter((e) => e.id !== id);
    proofRing = [entry, ...filtered].slice(0, MAX_ITEMS);
    lastLoadedAt = Date.now();
  } catch {
    // Never let proof cache errors affect order completion
  }
}

/**
 * Fail-closed wrapper for completion sites: verifies the package is not ADMIN_ONLY_TEMP
 * before pushing into the public login proof feed.
 */
export async function recordCompletedOrderProofIfPublic(input: {
  orderId: string;
  packageId?: string | null;
  packageName: string;
  playerId?: string | null;
  playerIdEnc?: string | null;
  completedAt: string;
}): Promise<void> {
  try {
    if (input.packageId && isMongooseConnected()) {
      const pkg = (await PackageModel.findById(input.packageId)
        .select({ visibilityMode: 1 })
        .lean()) as { visibilityMode?: string | null } | null;
      if (pkg?.visibilityMode === 'ADMIN_ONLY_TEMP') {
        return;
      }
    }
    recordCompletedOrderProof(input);
  } catch {
    // Fail-closed: never risk exposing an admin-only order on public proof feed
  }
}

async function warmProofCacheFromDb(): Promise<void> {
  if (!isMongooseConnected()) {
    // Do not hang on Mongoose buffering during cold start; allow immediate retry once connected
    return;
  }
  if (loadingPromise) return loadingPromise;
  loadingPromise = (async () => {
    try {
      // Exact equality + sort on compound index { orderStatus: 1, completedAt: -1 }
      // Strict projection keeps payloads tiny and avoids loading full order documents.
      const docs = (await OrderModel.find({
        orderStatus: 'COMPLETED',
      })
        .select({
          _id: 1,
          packageId: 1,
          packageNameSnapshot: 1,
          playerIdEnc: 1,
          completedAt: 1,
          updatedAt: 1,
          createdAt: 1,
        })
        .sort({ completedAt: -1, updatedAt: -1 })
        .limit(MAX_ITEMS)
        .maxTimeMS(6000)
        .lean()) as any[];

      const allPkgIds = Array.from(
        new Set(docs.filter((d) => d.packageId).map((d) => String(d.packageId)))
      );
      const pkgMap = new Map<string, string>();
      const adminOnlyPkgIds = new Set<string>();
      if (allPkgIds.length > 0) {
        const pkgs = (await PackageModel.find({ _id: { $in: allPkgIds } })
          .select({ _id: 1, name: 1, visibilityMode: 1 })
          .lean()) as any[];
        for (const p of pkgs) {
          if (!p?._id) continue;
          const pid = String(p._id);
          if (p.visibilityMode === 'ADMIN_ONLY_TEMP') {
            adminOnlyPkgIds.add(pid);
          }
          if (p.name) pkgMap.set(pid, String(p.name));
        }
      }

      const entries: InternalProofEntry[] = docs
        .filter((d) => !(d.packageId && adminOnlyPkgIds.has(String(d.packageId))))
        .map((d) => {
          const rawPkg = d.packageNameSnapshot || pkgMap.get(String(d.packageId)) || 'Top-Up Pack';
          const rawPlayer = d.playerIdEnc ? safeDecrypt(d.playerIdEnc) : '';
          return {
            id: makeAnonId(`proof:${d._id}`),
            maskedPlayerId: maskPlayerId(rawPlayer),
            packageLabel: dedupeAdjacentWords(rawPkg).slice(0, 48),
            completedAt: d.completedAt || d.updatedAt || d.createdAt || new Date().toISOString(),
          };
        });

      // Keep newest first in case any legacy completed order had null completedAt
      entries.sort((a, b) => (Date.parse(b.completedAt) || 0) - (Date.parse(a.completedAt) || 0));

      proofRing = entries.slice(0, MAX_ITEMS);
      lastLoadedAt = Date.now();
      console.info(`[recent-proof] Warmed ${proofRing.length} completed order proof item(s).`);
    } catch (err: any) {
      // Keep stale cache if DB is temporarily waking/unavailable and retry shortly
      lastLoadedAt = Date.now() - CACHE_TTL_MS + RETRY_ON_ERROR_MS;
      console.warn('[recent-proof] Could not warm proof cache:', err?.message || err);
    } finally {
      loadingPromise = null;
    }
  })();
  return loadingPromise;
}

/**
 * Call once after MongoDB connects so the login proof feed is warm before the first request.
 */
export async function warmProofCacheOnStartup(): Promise<void> {
  await warmProofCacheFromDb();
}

export async function getPublicRecentProof(): Promise<{ items: PublicProofEntry[]; updatedAt: string }> {
  const now = Date.now();
  const isNeverLoaded = lastLoadedAt === 0;
  const isEmpty = proofRing.length === 0;
  const isStale = now - lastLoadedAt > (isEmpty ? RETRY_ON_ERROR_MS : CACHE_TTL_MS);
  if (isNeverLoaded || isStale) {
    await warmProofCacheFromDb();
  }
  const items: PublicProofEntry[] = proofRing.slice(0, MAX_ITEMS).map((entry) => ({
    id: entry.id,
    maskedPlayerId: entry.maskedPlayerId,
    packageLabel: entry.packageLabel,
    completedAt: entry.completedAt,
    relativeTime: formatRelativeTime(entry.completedAt),
  }));
  return {
    items,
    updatedAt: new Date(lastLoadedAt || Date.now()).toISOString(),
  };
}
