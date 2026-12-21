const DEVICE_ID_KEY = 'topupstore_device_id';

let cachedDeviceId: string | null = null;

function readDeviceCookie(): string | null {
  try {
    const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${DEVICE_ID_KEY}=([^;]+)`));
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

function writeDeviceCookie(value: string): void {
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${DEVICE_ID_KEY}=${encodeURIComponent(value)}; Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax${secure}`;
  } catch {
    // ignore cookie errors in restricted contexts
  }
}

function generateDeviceId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `dev_${crypto.randomUUID().replace(/-/g, '')}`;
    }
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `dev_${hex}`;
    }
  } catch {
    // fall through to Math.random fallback
  }
  return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
}

export function getOrCreateDeviceId(): string {
  if (cachedDeviceId && cachedDeviceId.length >= 8) {
    return cachedDeviceId;
  }

  let existing: string | null = null;
  try {
    existing = window.localStorage.getItem(DEVICE_ID_KEY);
  } catch {
    // iOS Private Browsing / restricted WebView
  }
  if (!existing || existing.length < 8) {
    try {
      existing = window.sessionStorage.getItem(DEVICE_ID_KEY);
    } catch {
      // ignore
    }
  }
  if (!existing || existing.length < 8) {
    existing = readDeviceCookie();
  }

  const finalId = existing && existing.length >= 8 ? existing : generateDeviceId();
  cachedDeviceId = finalId;

  try {
    window.localStorage.setItem(DEVICE_ID_KEY, finalId);
  } catch {
    // ignore
  }
  try {
    window.sessionStorage.setItem(DEVICE_ID_KEY, finalId);
  } catch {
    // ignore
  }
  writeDeviceCookie(finalId);

  return finalId;
}

export function getDeviceLabel(): string {
  try {
    const ua = navigator.userAgent || '';
    const isMobile = /Mobi|Android|iPhone|iPad/i.test(ua);
    const os = /Windows/i.test(ua)
      ? 'Windows'
      : /Android/i.test(ua)
        ? 'Android'
        : /iPhone|iPad|iOS/i.test(ua)
          ? 'iOS'
          : /Mac OS X/i.test(ua)
            ? 'macOS'
            : /Linux/i.test(ua)
              ? 'Linux'
              : 'Device';
    const browser = /Edg/i.test(ua)
      ? 'Edge'
      : /Chrome/i.test(ua)
        ? 'Chrome'
        : /Firefox/i.test(ua)
          ? 'Firefox'
          : /Safari/i.test(ua)
            ? 'Safari'
            : 'Browser';
    return `${os} · ${browser}${isMobile ? ' Mobile' : ''}`.slice(0, 80);
  } catch {
    return 'Browser Device';
  }
}
