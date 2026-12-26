import { BoundedCache } from './thProxyService.ts';

/**
 * Server-side TTL cache strictly for SUCCESSFUL player name verification lookups.
 * Failed / NOT_FOUND / unavailable lookups are NEVER cached so transient glitches recover immediately.
 */

export interface CachedPlayerValidation {
  ok: true;
  playerName: string;
  provider?: string;
  cached?: boolean;
  message?: string;
  [key: string]: unknown;
}

const NAME_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_ENTRIES = 1000;

const nameCache = new BoundedCache<CachedPlayerValidation>(MAX_ENTRIES);

function buildKey(scope: string, playerId: string, serverId?: string): string {
  const cleanScope = String(scope || '').trim().toUpperCase();
  const cleanPid = String(playerId || '').trim();
  const cleanSrv = String(serverId || '').trim();
  return `${cleanScope}:${cleanPid}:${cleanSrv}`;
}

export function getCachedPlayerName(
  scope: string,
  playerId: string,
  serverId?: string
): CachedPlayerValidation | null {
  const hit = nameCache.get(buildKey(scope, playerId, serverId));
  if (!hit) return null;
  return { ...hit, cached: true };
}

export function setCachedPlayerName(
  scope: string,
  playerId: string,
  serverId: string | undefined,
  payload: Record<string, unknown>
): void {
  const ok = payload.ok === true || payload.valid === true;
  const playerName =
    typeof payload.playerName === 'string'
      ? payload.playerName.trim()
      : typeof payload.nickname === 'string'
        ? payload.nickname.trim()
        : '';
  if (!ok || !playerName) return;

  // Guard against caching error/sentinel strings as names
  if (/\b(not found|invalid|unable|failed|error|unavailable|timeout)\b/i.test(playerName)) {
    return;
  }

  nameCache.set(
    buildKey(scope, playerId, serverId),
    {
      ...payload,
      ok: true,
      playerName,
    },
    NAME_CACHE_TTL_MS
  );
}

export function clearPlayerNameCache(): void {
  nameCache.clear();
}
