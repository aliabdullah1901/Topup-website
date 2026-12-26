import { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff, Send } from 'lucide-react';
import { apiFetch, ApiError } from '../../lib/api';

interface AdminAlertsControlProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const cleaned = base64String.trim().replace(/^["']|["']$/g, '').replace(/\s+/g, '');
  const padding = '='.repeat((4 - (cleaned.length % 4)) % 4);
  const base64 = (cleaned + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function keysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function getPushRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  const byRoot = await navigator.serviceWorker.getRegistration('/');
  if (byRoot) return byRoot;
  const byPath = await navigator.serviceWorker.getRegistration('/sw.js');
  if (byPath) return byPath;
  return navigator.serviceWorker.getRegistration();
}

function formatPushError(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  const msg = err instanceof Error ? err.message : String(err || '');
  const lower = msg.toLowerCase();
  if (
    lower.includes('push service error') ||
    lower.includes('registration failed') ||
    (err instanceof DOMException && err.name === 'AbortError')
  ) {
    return (
      'Android Chrome push service rejected registration. Turn off VPN / Private DNS / AdBlock, ' +
      'ensure Google Play Services is updated, clear site data for this page in Chrome, and try again.'
    );
  }
  return msg || 'Unable to update admin alerts.';
}

export function AdminAlertsControl({ onNotify }: AdminAlertsControlProps) {
  const [supported, setSupported] = useState(true);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [configMessage, setConfigMessage] = useState<string | null>(null);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>('default');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [discordEnabled, setDiscordEnabled] = useState<boolean | null>(null);
  const [discordMessage, setDiscordMessage] = useState<string | null>(null);
  const [testingDiscord, setTestingDiscord] = useState(false);

  const checkState = useCallback(async () => {
    try {
      const discordRes = await apiFetch<{
        enabled: boolean;
        message?: string | null;
      }>('/api/v1/admin/push/discord-status');
      setDiscordEnabled(Boolean(discordRes.enabled));
      setDiscordMessage(discordRes.message || null);
    } catch {
      setDiscordEnabled(false);
      setDiscordMessage(null);
    }

    const canPush =
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window;
    setSupported(canPush);
    if (!canPush) return;

    setPermission(Notification.permission);

    try {
      const keyRes = await apiFetch<{
        configured: boolean;
        publicKey: string | null;
        message?: string | null;
      }>('/api/v1/admin/push/public-key');
      setConfigured(Boolean(keyRes.configured));
      setPublicKey(keyRes.publicKey || null);
      setConfigMessage(keyRes.message || null);
    } catch {
      setConfigured(false);
      setPublicKey(null);
      setConfigMessage(null);
    }

    try {
      const reg = await getPushRegistration();
      if (reg) {
        const sub = await reg.pushManager.getSubscription();
        setSubscribed(Boolean(sub));
      } else {
        setSubscribed(false);
      }
    } catch {
      setSubscribed(false);
    }
  }, []);

  useEffect(() => {
    void checkState();
  }, [checkState]);

  async function handleToggleAlerts() {
    if (!supported) {
      onNotify('error', 'Push alerts are not supported in this browser.');
      return;
    }
    setBusy(true);
    try {
      if (subscribed) {
        const reg = await getPushRegistration();
        const sub = reg ? await reg.pushManager.getSubscription() : null;
        if (sub) {
          const endpoint = sub.endpoint;
          await sub.unsubscribe().catch(() => {});
          await apiFetch('/api/v1/admin/push/unsubscribe', {
            method: 'DELETE',
            body: JSON.stringify({ endpoint }),
          }).catch(() => {});
        }
        setSubscribed(false);
        onNotify('success', 'Admin alerts disabled on this device.');
        return;
      }

      if (!configured || !publicKey) {
        onNotify(
          'error',
          configMessage || 'Push keys (VAPID) are not configured on the server yet.'
        );
        return;
      }

      const appServerKey = urlBase64ToUint8Array(publicKey);
      if (appServerKey.length !== 65 || appServerKey[0] !== 0x04) {
        throw new Error('Server VAPID_PUBLIC_KEY is invalid (expected 65-byte uncompressed P-256 key).');
      }

      const perm =
        Notification.permission === 'granted'
          ? 'granted'
          : await Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        onNotify('error', 'Notifications blocked. Allow notifications in browser settings.');
        return;
      }

      let reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await reg.update().catch(() => {});
      reg = await navigator.serviceWorker.ready;

      let sub = await reg.pushManager.getSubscription();
      if (sub) {
        const existingKey = sub.options?.applicationServerKey
          ? new Uint8Array(sub.options.applicationServerKey)
          : null;
        if (!existingKey || !keysEqual(existingKey, appServerKey)) {
          await sub.unsubscribe().catch(() => {});
          sub = null;
        }
      }

      if (!sub) {
        try {
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: appServerKey,
          });
        } catch (firstErr) {
          // Android Chrome FCM frequently fails transiently on first subscribe right after SW install.
          const isPushAbort =
            (firstErr instanceof DOMException && firstErr.name === 'AbortError') ||
            (firstErr instanceof Error &&
              /push service error|registration failed/i.test(firstErr.message));
          if (!isPushAbort) throw firstErr;

          await new Promise((r) => setTimeout(r, 1200));
          const staleSub = await reg.pushManager.getSubscription().catch(() => null);
          if (staleSub) await staleSub.unsubscribe().catch(() => {});
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: appServerKey,
          });
        }
      }

      const json = sub.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        throw new Error('Browser returned an incomplete push subscription.');
      }

      await apiFetch('/api/v1/admin/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: {
            p256dh: json.keys.p256dh,
            auth: json.keys.auth,
          },
        }),
      });

      setSubscribed(true);
      onNotify('success', 'Admin alerts enabled on this device.');
    } catch (err) {
      onNotify('error', formatPushError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleTestAlert() {
    setTesting(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        sent: number;
        removed: number;
        failed: number;
        configured: boolean;
      }>('/api/v1/admin/push/test', { method: 'POST' });

      if (res.sent > 0) {
        onNotify('success', `Test alert sent to ${res.sent} device(s).`);
      } else {
        onNotify('error', 'No active admin push device found. Enable alerts first.');
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError ? err.message : 'Unable to send test alert.'
      );
    } finally {
      setTesting(false);
    }
  }

  async function handleTestDiscord() {
    setTestingDiscord(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        status?: number | null;
        message?: string | null;
      }>('/api/v1/admin/push/discord-test', { method: 'POST' });

      if (res.ok) {
        onNotify('success', 'Discord test alert sent.');
      } else {
        onNotify('error', res.message || 'Discord alert delivery failed.');
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof ApiError ? err.message : 'Unable to send Discord test alert.'
      );
    } finally {
      setTestingDiscord(false);
    }
  }

  return (
    <div className="p-3 border-t border-[#22242A] space-y-2 shrink-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium uppercase tracking-wide text-[#8E929E]">
          Admin Alerts
        </span>
        {!supported ? (
          <span className="text-[10px] font-mono text-[#71717A]">Unsupported</span>
        ) : configured === false ? (
          <span className="text-[10px] font-mono text-[#FBBF24]">Unset</span>
        ) : permission === 'denied' ? (
          <span className="text-[10px] font-mono text-[#F87171]">Blocked</span>
        ) : (
          <span
            className={`text-[10px] font-mono ${
              subscribed ? 'text-[#4ADE80]' : 'text-[#8E929E]'
            }`}
          >
            {subscribed ? 'Active' : 'Off'}
          </span>
        )}
      </div>

      <button
        type="button"
        onClick={handleToggleAlerts}
        disabled={busy || !supported || (!subscribed && configured === false)}
        className={`w-full h-9 px-2.5 text-[12px] font-medium rounded-[4px] border flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 ${
          subscribed
            ? 'bg-[#132218] border-[#22C55E]/30 text-[#86EFAC] hover:bg-[#193022]'
            : 'bg-[#0B0C0E] border-[#22242A] text-[#D4D6DC] hover:text-[#FAFAFA] hover:bg-[#1A1C21]'
        }`}
      >
        {subscribed ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
        <span className="truncate">
          {busy ? 'Updating...' : subscribed ? 'Disable Admin Alerts' : 'Enable Admin Alerts'}
        </span>
      </button>

      {supported && configured === false && configMessage && (
        <p className="text-[11px] leading-snug text-[#FBBF24] break-words">
          {configMessage}
        </p>
      )}

      {supported && subscribed && (
        <button
          type="button"
          onClick={handleTestAlert}
          disabled={testing}
          className="w-full h-8 px-2.5 text-[11.5px] font-medium rounded-[4px] border border-[#22242A] bg-[#0B0C0E] text-[#A1A5B0] hover:text-[#F4F4F5] hover:bg-[#1A1C21] flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
        >
          <Send className="w-3 h-3" />
          <span>{testing ? 'Sending...' : 'Send Test Alert'}</span>
        </button>
      )}

      <div className="pt-2 border-t border-[#22242A] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium uppercase tracking-wide text-[#8E929E]">
            Discord Alerts
          </span>
          {discordEnabled === null ? (
            <span className="text-[10px] font-mono text-[#71717A]">Checking</span>
          ) : discordEnabled ? (
            <span className="text-[10px] font-mono text-[#4ADE80]">Configured via env</span>
          ) : (
            <span className="text-[10px] font-mono text-[#FBBF24]">Not set</span>
          )}
        </div>

        <button
          type="button"
          onClick={handleTestDiscord}
          disabled={testingDiscord || discordEnabled !== true}
          className="w-full h-8 px-2.5 text-[11.5px] font-medium rounded-[4px] border border-[#22242A] bg-[#0B0C0E] text-[#A1A5B0] hover:text-[#F4F4F5] hover:bg-[#1A1C21] flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
        >
          <Send className="w-3 h-3" />
          <span>{testingDiscord ? 'Sending...' : 'Send Discord Test'}</span>
        </button>

        {discordEnabled === false && discordMessage && (
          <p className="text-[11px] leading-snug text-[#FBBF24] break-words">
            {discordMessage}
          </p>
        )}
      </div>
    </div>
  );
}
