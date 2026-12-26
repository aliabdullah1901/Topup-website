/**
 * Non-sensitive recent Player ID / verified account name chips.
 * Strictly user-scoped, stores ZERO tokens/CSRF secrets/receipts/redeem codes,
 * and is cleared immediately on logout or explicit Clear button.
 */

export interface RecentPlayerEntry {
  playerId: string;
  accountName: string;
  updatedAt: number;
}

const STORAGE_PREFIX = 'candy_recent_pids_v1:';
const MAX_ENTRIES = 8;

function storageKey(userId: string): string {
  return `${STORAGE_PREFIX}${String(userId || 'anon').trim()}`;
}

export function loadRecentPlayers(userId: string | undefined | null): RecentPlayerEntry[] {
  if (!userId) return [];
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x) =>
          x &&
          typeof x.playerId === 'string' &&
          /^\d{3,24}$/.test(x.playerId) &&
          typeof x.accountName === 'string'
      )
      .map((x) => ({
        playerId: String(x.playerId),
        accountName: String(x.accountName).slice(0, 80),
        updatedAt: Number.isFinite(Number(x.updatedAt)) ? Number(x.updatedAt) : Date.now(),
      }))
      .slice(0, MAX_ENTRIES);
  } catch {
    return [];
  }
}

export function saveRecentPlayer(
  userId: string | undefined | null,
  playerId: string,
  accountName: string
): RecentPlayerEntry[] {
  if (!userId) return [];
  const cleanId = String(playerId || '').trim();
  const cleanName = String(accountName || '').trim().slice(0, 80);
  if (!/^\d{3,24}$/.test(cleanId) || !cleanName) {
    return loadRecentPlayers(userId);
  }

  const current = loadRecentPlayers(userId).filter((e) => e.playerId !== cleanId);
  const next: RecentPlayerEntry[] = [
    { playerId: cleanId, accountName: cleanName, updatedAt: Date.now() },
    ...current,
  ].slice(0, MAX_ENTRIES);

  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(next));
  } catch {
    // ignore storage quota / private mode errors
  }
  return next;
}

export function clearRecentPlayersForUser(userId: string | undefined | null): void {
  if (!userId) return;
  try {
    window.localStorage.removeItem(storageKey(userId));
  } catch {
    // ignore
  }
}

/**
 * Wipes all recent-player entries across all users on logout so no cross-user data lingers.
 */
export function clearAllRecentPlayers(): void {
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(STORAGE_PREFIX)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // ignore
  }
}
