let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: () => void): void {
  unauthorizedHandler = fn;
}

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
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
  const res = await fetch(apiUrl(path), {
    ...rest,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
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
    if ((res.status === 401 || res.status === 403) && !skipAuthReset && unauthorizedHandler) {
      unauthorizedHandler();
    }
    throw new ApiError(
      res.status,
      data?.error || `HTTP_${res.status}`,
      data?.message || `Request failed with status ${res.status}`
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
