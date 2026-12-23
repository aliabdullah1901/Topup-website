import { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff, Send } from 'lucide-react';
import { apiFetch, ApiError } from '../../lib/api';

interface AdminAlertsControlProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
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

  const checkState = useCallback(async () => {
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
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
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
        const reg = await navigator.serviceWorker.getRegistration('/sw.js');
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

      const perm =
        Notification.permission === 'granted'
          ? 'granted'
          : await Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        onNotify('error', 'Notifications blocked. Allow notifications in browser settings.');
        return;
      }

      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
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
      onNotify(
        'error',
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to update admin alerts.'
      );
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
    </div>
  );
}
