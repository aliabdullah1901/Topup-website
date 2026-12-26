import { getOrCreateDeviceId } from './device';

const SESSION_TOKEN_KEY = 'topupstore_session_token';
let cachedAuthToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: () => void): void {
  unauthorizedHandler = fn;
}

export function getAuthToken(): string | null {
  if (cachedAuthToken) return cachedAuthToken;
  try {
    const stored = window.localStorage.getItem(SESSION_TOKEN_KEY) || window.sessionStorage.getItem(SESSION_TOKEN_KEY);
    if (stored && stored.length > 10) {
      cachedAuthToken = stored;
      return stored;
    }
  } catch {
    // ignore storage errors on iOS Private Browsing
  }
  return null;
}

export function setAuthToken(token: string | null | undefined): void {
  if (!token) {
    clearAuthToken();
    return;
  }
  cachedAuthToken = token;
  try {
    window.localStorage.setItem(SESSION_TOKEN_KEY, token);
  } catch {
    // ignore
  }
  try {
    window.sessionStorage.setItem(SESSION_TOKEN_KEY, token);
  } catch {
    // ignore
  }
}

export function clearAuthToken(): void {
  cachedAuthToken = null;
  try {
    window.localStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // ignore
  }
  try {
    window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // ignore
  }
}

export function getAuthHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export class ApiError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown> | null;

  constructor(
    status: number,
    code: string,
    message: string,
    details: Record<string, unknown> | null = null
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { skipAuthReset?: boolean } = {}
): Promise<T> {
  const { skipAuthReset, headers, ...rest } = options;
  const deviceId = getOrCreateDeviceId();
  const res = await fetch(apiUrl(path), {
    ...rest,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      'X-Device-Id': deviceId,
      ...getAuthHeaders(),
      ...(headers || {}),
    },
  });

  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    const errCode = data?.error || `HTTP_${res.status}`;
    const isAuthRevocation =
      res.status === 401 ||
      (res.status === 403 &&
        (errCode === 'DEVICE_NOT_REGISTERED' ||
          errCode === 'ACCOUNT_BLOCKED' ||
          errCode === 'SESSION_REVOKED' ||
          errCode === 'SESSION_EXPIRED'));
    if (isAuthRevocation && !skipAuthReset) {
      clearAuthToken();
      if (unauthorizedHandler) unauthorizedHandler();
    }
    throw new ApiError(
      res.status,
      errCode,
      data?.message || `Request failed with status ${res.status}`,
      data && typeof data === 'object' ? (data as Record<string, unknown>) : null
    );
  }

  return data as T;
}

export function formatPkr(minorUnits: number): string {
  const safe = Number.isFinite(minorUnits) ? minorUnits : 0;
  const amount = safe / 100;
  const hasDecimals = Math.abs(safe % 100) !== 0;
  return `Rs. ${amount.toLocaleString('en-US', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

export function formatUsd(minorUnits: number | null | undefined, exactStr?: string | null): string {
  if (exactStr && exactStr.trim()) {
    const raw = exactStr.trim();
    const num = Number(raw);
    if (Number.isFinite(num)) {
      if (raw.includes('.')) {
        const [intPart, decPart] = raw.split('.');
        const trimmed = (decPart || '').replace(/0+$/, '');
        const finalDec = trimmed.length >= 2 ? trimmed.slice(0, 6) : (decPart || '').padEnd(2, '0').slice(0, 2);
        return `$${intPart}.${finalDec}`;
      }
      return `$${num.toFixed(2)}`;
    }
  }
  const safe = typeof minorUnits === 'number' && Number.isFinite(minorUnits) ? minorUnits : 0;
  return `$${(safe / 100).toFixed(2)}`;
}

export function formatMoney(minorUnits: number): string {
  return formatPkr(minorUnits);
}

export function formatTimestamp(iso: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
