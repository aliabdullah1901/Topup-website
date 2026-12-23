import { apiUrl } from './api';
import type {
  ManualNoticeItem,
  PublicManualNoticesResponse,
} from '../types/portal';

const EMPTY_NOTICES: PublicManualNoticesResponse = {
  enabled: false,
  items: [],
  updatedAt: '',
};

export async function fetchPublicManualNotices(): Promise<PublicManualNoticesResponse> {
  try {
    const res = await fetch(apiUrl('/api/v1/public/notices'), {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-cache',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      console.warn(`[manual-notices] Non-200 response: HTTP ${res.status}`);
      return EMPTY_NOTICES;
    }
    const data = await res.json();
    if (!data || typeof data !== 'object') {
      console.warn('[manual-notices] Unexpected response shape.');
      return EMPTY_NOTICES;
    }
    const items: ManualNoticeItem[] = Array.isArray(data.items)
      ? data.items.filter(
          (item: any) =>
            item &&
            typeof item.id === 'string' &&
            typeof item.title === 'string' &&
            typeof item.message === 'string' &&
            item.active === true &&
            (item.level === 'INFO' || item.level === 'DELAY' || item.level === 'PAUSED')
        )
      : [];
    return {
      enabled: Boolean(data.enabled),
      items: Boolean(data.enabled) ? items : [],
      updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : '',
    };
  } catch (err) {
    const reason = err instanceof Error ? err.name : 'network_error';
    console.warn(`[manual-notices] Failed to fetch notices (${reason}).`);
    return EMPTY_NOTICES;
  }
}

export function isGlobalNotice(notice: ManualNoticeItem): boolean {
  return !notice.packIds || notice.packIds.length === 0;
}

export function noticeAppliesToPack(notice: ManualNoticeItem, packId: string): boolean {
  if (!notice.active) return false;
  return isGlobalNotice(notice) || notice.packIds!.includes(packId);
}

export function getActiveNoticesForPack(
  config: PublicManualNoticesResponse | null | undefined,
  packId: string
): ManualNoticeItem[] {
  if (!config || !config.enabled) return [];
  const priority = { PAUSED: 0, DELAY: 1, INFO: 2 } as const;
  return config.items
    .filter((item) => noticeAppliesToPack(item, packId))
    .sort((a, b) => priority[a.level] - priority[b.level]);
}

export function getPausedNoticeForPack(
  config: PublicManualNoticesResponse | null | undefined,
  packId: string
): ManualNoticeItem | null {
  if (!config || !config.enabled) return null;
  return (
    config.items.find(
      (item) => item.active && item.level === 'PAUSED' && noticeAppliesToPack(item, packId)
    ) || null
  );
}
