import { useCallback, useEffect, useState } from 'react';
import { Database, RefreshCw, RotateCw, ShieldAlert, CheckCircle2, Wifi } from 'lucide-react';
import { apiFetch, ApiError, formatTimestamp, formatUsd } from '../../lib/api';
import type { ProviderBalances, StorageStats, ThProxyPublicStatus } from '../../types/portal';
import { StatusTag } from '../StatusTag';

interface AdminProvidersProps {
  providers: ProviderBalances | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
}

export function AdminProviders({ providers, loading, onRefresh }: AdminProvidersProps) {
  const [proxyState, setProxyState] = useState<ThProxyPublicStatus | null>(null);
  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);
  const [whitelistInput, setWhitelistInput] = useState('');
  const [proxyBusy, setProxyBusy] = useState<string | null>(null);
  const [proxyMsg, setProxyMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const loadProxyAndStorage = useCallback(async () => {
    try {
      const [p, s] = await Promise.all([
        apiFetch<ThProxyPublicStatus>('/api/v1/admin/th-proxy/status'),
        apiFetch<StorageStats>('/api/v1/admin/storage/stats'),
      ]);
      setProxyState(p);
      setStorageStats(s);
      if (p.detectedIp || p.activeIp) {
        setWhitelistInput((prev) => prev || p.detectedIp || p.activeIp || '');
      }
    } catch {
      // keep existing UI
    }
  }, []);

  useEffect(() => {
    loadProxyAndStorage();
  }, [loadProxyAndStorage]);

  async function handleConfirmWhitelist() {
    if (!whitelistInput.trim()) return;
    setProxyBusy('whitelist');
    setProxyMsg(null);
    try {
      const next = await apiFetch<ThProxyPublicStatus>('/api/v1/admin/th-proxy/whitelist-ip', {
        method: 'POST',
        body: JSON.stringify({ ip: whitelistInput.trim() }),
      });
      setProxyState(next);
      setProxyMsg({ tone: 'success', text: `Whitelisted IP confirmed: ${next.whitelistedIp}` });
    } catch (err) {
      setProxyMsg({ tone: 'error', text: err instanceof ApiError ? err.message : 'Failed to save IP.' });
    } finally {
      setProxyBusy(null);
    }
  }

  async function handleRotateProxy() {
    setProxyBusy('rotate');
    setProxyMsg(null);
    try {
      const res = await apiFetch<{ ok: boolean; message: string; state: ThProxyPublicStatus }>(
        '/api/v1/admin/th-proxy/rotate',
        { method: 'POST', body: JSON.stringify({ reason: 'admin_manual_rotate' }) }
      );
      setProxyState(res.state);
      if (res.state.activeIp) setWhitelistInput(res.state.activeIp);
      setProxyMsg({ tone: res.ok ? 'success' : 'error', text: res.message });
    } catch (err) {
      setProxyMsg({ tone: 'error', text: err instanceof ApiError ? err.message : 'Rotation failed.' });
    } finally {
      setProxyBusy(null);
    }
  }

  async function handleTestBalance() {
    setProxyBusy('test');
    setProxyMsg(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        balanceUsd: number | null;
        message: string;
        state: ThProxyPublicStatus;
      }>('/api/v1/admin/th-proxy/test-balance', { method: 'POST' });
      setProxyState(res.state);
      setProxyMsg({
        tone: res.ok ? 'success' : 'error',
        text: res.ok
          ? `${res.message} TH balance: $${Number(res.balanceUsd ?? 0).toFixed(2)}`
          : res.message,
      });
    } catch (err) {
      setProxyMsg({ tone: 'error', text: err instanceof ApiError ? err.message : 'Proxy test failed.' });
    } finally {
      setProxyBusy(null);
    }
  }

  const ragner = providers?.ragner;
  const th = providers?.th;
  const gorib = providers?.gorib;
  const warnThreshold = providers?.lowBalanceWarnCents ?? 2500;

  const cards = [
    {
      key: 'RAGNER',
      name: 'Ragner (Direct)',
      configured: Boolean(ragner?.configured),
      balanceText: ragner?.configured && ragner.balance !== null ? `$${Number(ragner.balance).toFixed(2)}` : '—',
      lowBalance: Boolean(ragner?.lowBalance),
      error: ragner?.error || null,
      envHint: 'RAGNER_API_KEY',
      account: ragner?.username || '',
    },
    {
      key: 'TH_GAMER',
      name: 'TH Gamers (Proxied)',
      configured: Boolean(th?.configured),
      balanceText: th?.configured && th.balanceUsd !== null ? `$${th.balanceUsd.toFixed(2)}` : '—',
      lowBalance: Boolean(th?.lowBalance),
      error: th?.error || null,
      envHint: 'TH_API_KEY',
      account: proxyState?.activeIp ? `IP ${proxyState.activeIp}` : '',
    },
    {
      key: 'GORIB',
      name: 'GORIB (Direct)',
      configured: Boolean(gorib?.configured),
      balanceText: gorib?.configured && gorib.balanceUsd !== null ? `$${gorib.balanceUsd.toFixed(2)}` : '—',
      lowBalance: Boolean(gorib?.lowBalance),
      error: gorib?.error || null,
      envHint: 'GORIB_API_KEY',
      account: gorib?.accountName || '',
    },
  ];

  const totalUsdCents =
    (ragner?.configured && ragner.balanceCents ? ragner.balanceCents : 0) +
    (th?.configured && th.balanceCents ? th.balanceCents : 0) +
    (gorib?.configured && gorib.balanceCents ? gorib.balanceCents : 0);

  const proxyBadgeTone =
    proxyState?.status === 'ACTIVE'
      ? 'success'
      : proxyState?.status === 'NEEDS_WHITELIST'
        ? 'warning'
        : proxyState?.status === 'DEGRADED_NO_PROXY'
          ? 'danger'
          : 'neutral';

  return (
    <div className="space-y-5">
      <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
        <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-semibold text-[#F4F4F5]">Balance Check</h2>
            <p className="text-[12px] text-[#8E929E] mt-0.5">
              Live supplier balances in USD. Low balance warning below {formatUsd(warnThreshold)} moves new orders to Manual Processing automatically.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="text-right hidden sm:block">
              <div className="text-[11px] text-[#8E929E]">Combined Available (USD)</div>
              <div className="text-[14px] font-semibold font-mono tabular-nums text-[#F4F4F5]">
                {formatUsd(totalUsdCents)}
              </div>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                onRefresh();
                loadProxyAndStorage();
              }}
              className="h-8 px-3 text-[12px] font-medium text-[#F4F4F5] bg-[#0B0C0E] hover:bg-[#1A1C21] disabled:opacity-50 border border-[#22242A] rounded-[4px] flex items-center gap-1.5 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              {loading ? 'Checking...' : 'Refresh'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[#22242A]">
          {cards.map((card) => {
            const statusLabel = !card.configured
              ? 'Not Connected'
              : card.error
                ? 'Unavailable'
                : card.lowBalance
                  ? 'Low Balance'
                  : 'Ready';
            const statusTone = !card.configured
              ? 'neutral'
              : card.error
                ? 'danger'
                : card.lowBalance
                  ? 'warning'
                  : 'success';

            return (
              <div key={card.key} className="p-6 flex flex-col justify-between gap-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-[15px] font-semibold text-[#F4F4F5]">{card.name}</h3>
                    {card.account && (
                      <div className="text-[12px] text-[#8E929E] mt-0.5 font-mono">{card.account}</div>
                    )}
                  </div>
                  <StatusTag label={statusLabel} tone={statusTone} />
                </div>

                <div>
                  <div className="text-[11px] text-[#8E929E]">Available Balance (USD)</div>
                  <div
                    className={`text-[30px] font-semibold font-mono tabular-nums mt-1 ${
                      card.lowBalance ? 'text-[#FBBF24]' : 'text-[#F4F4F5]'
                    }`}
                  >
                    {card.balanceText}
                  </div>
                  {card.error && (
                    <p className="text-[12px] text-[#F87171] mt-2">{card.error}</p>
                  )}
                  {!card.configured && (
                    <p className="text-[12px] text-[#8E929E] mt-2">
                      Server secret <span className="font-mono text-[#D4D6DC]">{card.envHint}</span> is not set in this environment.
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {providers?.checkedAt && (
          <div className="px-4 py-2.5 border-t border-[#22242A] bg-[#0F1013] text-[11px] text-[#8E929E] font-mono">
            Last checked {formatTimestamp(providers.checkedAt)}
          </div>
        )}
      </section>

      {/* TH Gamers Static Proxy & IP Whitelist (Credentials NEVER exposed) */}
      <section className="bg-[#131417] border border-[#22242A] rounded-[6px] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Wifi className="w-4 h-4 text-[#93C5FD]" />
              <h2 className="text-[14px] font-semibold text-[#F4F4F5]">TH Gamers Proxy & IP Whitelist</h2>
              <StatusTag label={proxyState?.status || 'PENDING_PROXY'} tone={proxyBadgeTone} />
            </div>
            <p className="text-[12px] text-[#8E929E] mt-1">
              Static Webshare proxy applied strictly to TH Gamers. Ragner and GORIB stay direct. Only IPs are shown here — credentials remain encrypted on the server.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={proxyBusy !== null}
              onClick={handleTestBalance}
              className="h-8 px-3 text-[12px] font-medium bg-[#0B0C0E] hover:bg-[#1A1C21] border border-[#22242A] rounded-[4px] text-[#F4F4F5] disabled:opacity-50"
            >
              {proxyBusy === 'test' ? 'Testing...' : 'Test Balance'}
            </button>
            <button
              type="button"
              disabled={proxyBusy !== null}
              onClick={handleRotateProxy}
              className="h-8 px-3 text-[12px] font-medium bg-[#0B0C0E] hover:bg-[#1A1C21] border border-[#22242A] rounded-[4px] text-[#F4F4F5] flex items-center gap-1.5 disabled:opacity-50"
            >
              <RotateCw className={`w-3.5 h-3.5 ${proxyBusy === 'rotate' ? 'animate-spin' : ''}`} />
              Rotate Proxy
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[4px] p-3">
            <div className="text-[11px] text-[#8E929E]">Active Static IP</div>
            <div className="text-[15px] font-mono font-semibold text-[#F4F4F5] mt-1">
              {proxyState?.activeIp || 'None'}
            </div>
          </div>
          <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[4px] p-3">
            <div className="text-[11px] text-[#8E929E]">Detected Outbound IP</div>
            <div className="text-[15px] font-mono font-semibold text-[#F4F4F5] mt-1">
              {proxyState?.detectedIp || 'Not probed'}
            </div>
          </div>
          <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[4px] p-3">
            <div className="text-[11px] text-[#8E929E]">Whitelisted IP</div>
            <div className="text-[15px] font-mono font-semibold text-[#4ADE80] mt-1">
              {proxyState?.whitelistedIp || 'Not confirmed'}
            </div>
          </div>
        </div>

        {proxyState?.alertMessage && (
          <div className="px-3 py-2 rounded-[4px] bg-[#F59E0B]/10 border border-[#F59E0B]/30 text-[12px] text-[#FBBF24] flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{proxyState.alertMessage}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={whitelistInput}
            onChange={(e) => setWhitelistInput(e.target.value)}
            placeholder="IP whitelisted in TH Gamers (e.g. 123.45.67.89)"
            className="flex-1 min-w-[220px] h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
          />
          <button
            type="button"
            disabled={proxyBusy !== null || !whitelistInput.trim()}
            onClick={handleConfirmWhitelist}
            className="h-9 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px] flex items-center gap-1.5"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {proxyBusy === 'whitelist' ? 'Saving...' : 'Confirm Whitelisted IP'}
          </button>
        </div>

        {proxyMsg && (
          <p className={`text-[12px] ${proxyMsg.tone === 'success' ? 'text-[#4ADE80]' : 'text-[#F87171]'}`}>
            {proxyMsg.text}
          </p>
        )}

        {proxyState && proxyState.history.length > 0 && (
          <div className="pt-2 border-t border-[#22242A]">
            <div className="text-[11px] text-[#8E929E] mb-1.5">Recent Rotated IPs (max 10)</div>
            <div className="flex flex-wrap gap-2">
              {proxyState.history.slice(-6).reverse().map((h, i) => (
                <span
                  key={`${h.ip}-${i}`}
                  className="px-2 py-1 text-[11px] font-mono rounded-[4px] bg-[#0B0C0E] border border-[#22242A] text-[#A1A5B0]"
                  title={`${h.reason} · ${h.rotatedAt}`}
                >
                  {h.ip}
                </span>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Storage & Memory Usage (Atlas 512 MB / Render) */}
      {storageStats && (
        <section className="bg-[#131417] border border-[#22242A] rounded-[6px] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-[#A1A5B0]" />
              <h2 className="text-[14px] font-semibold text-[#F4F4F5]">Database Storage & Memory</h2>
            </div>
            {storageStats.warning && <StatusTag label="Near Limit (>75%)" tone="warning" />}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[12px]">
            <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[4px] p-3">
              <div className="text-[#8E929E] text-[11px]">MongoDB Used</div>
              <div className="font-mono font-semibold text-[#F4F4F5] mt-1">
                {storageStats.totalUsedMb} / {storageStats.limitMb} MB ({storageStats.usagePercent}%)
              </div>
            </div>
            <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[4px] p-3">
              <div className="text-[#8E929E] text-[11px]">Data / Indexes</div>
              <div className="font-mono font-semibold text-[#F4F4F5] mt-1">
                {storageStats.dataSizeMb} MB / {storageStats.indexSizeMb} MB
              </div>
            </div>
            <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[4px] p-3">
              <div className="text-[#8E929E] text-[11px]">Server RSS Memory</div>
              <div className="font-mono font-semibold text-[#F4F4F5] mt-1">
                {storageStats.memory.rssMb} / {storageStats.memory.maxMemoryMb} MB
              </div>
            </div>
            <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[4px] p-3">
              <div className="text-[#8E929E] text-[11px]">Node Heap Used</div>
              <div className="font-mono font-semibold text-[#F4F4F5] mt-1">
                {storageStats.memory.heapUsedMb} MB
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
