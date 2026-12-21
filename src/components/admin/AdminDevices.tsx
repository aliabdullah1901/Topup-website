import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Copy, KeyRound, Plus, RefreshCw, Search, Smartphone, Trash2 } from 'lucide-react';
import { apiFetch, ApiError, formatTimestamp } from '../../lib/api';
import type {
  DeviceAuditLogRecord,
  InvitationCodeRecord,
  RegisteredDeviceRecord,
} from '../../types/portal';
import { StatusTag } from '../StatusTag';

interface AdminDevicesProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

export function AdminDevices({ onNotify }: AdminDevicesProps) {
  const [codes, setCodes] = useState<InvitationCodeRecord[]>([]);
  const [devices, setDevices] = useState<RegisteredDeviceRecord[]>([]);
  const [logs, setLogs] = useState<DeviceAuditLogRecord[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const [label, setLabel] = useState('');
  const [maxDevices, setMaxDevices] = useState('1');
  const [expiresInHours, setExpiresInHours] = useState('168');
  const [createdPlainCode, setCreatedPlainCode] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [revokeTarget, setRevokeTarget] = useState<RegisteredDeviceRecord | null>(null);
  const [revokeReason, setRevokeReason] = useState('Removed by admin');
  const [releaseQuota, setReleaseQuota] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [deleteCodeTarget, setDeleteCodeTarget] = useState<InvitationCodeRecord | null>(null);
  const [deletingCode, setDeletingCode] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cRes, dRes, lRes] = await Promise.all([
        apiFetch<{ codes: InvitationCodeRecord[] }>('/api/v1/admin/invite-codes'),
        apiFetch<{ devices: RegisteredDeviceRecord[] }>(
          `/api/v1/admin/devices${search.trim() ? `?search=${encodeURIComponent(search.trim())}` : ''}`
        ),
        apiFetch<{ logs: DeviceAuditLogRecord[] }>('/api/v1/admin/device-audit-logs'),
      ]);
      setCodes(cRes.codes);
      setDevices(dRes.devices);
      setLogs(lRes.logs);
    } catch (err) {
      if (err instanceof ApiError) onNotify('error', err.message);
    } finally {
      setLoading(false);
    }
  }, [onNotify, search]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleCreateInvite(e: FormEvent) {
    e.preventDefault();
    setCreating(true);
    setCreatedPlainCode(null);
    try {
      const res = await apiFetch<{ invite: InvitationCodeRecord; plainCode: string }>(
        '/api/v1/admin/invite-codes',
        {
          method: 'POST',
          body: JSON.stringify({
            label: label.trim() || 'Device Invite',
            maxDevices: Math.max(1, Number(maxDevices) || 1),
            expiresInHours: expiresInHours ? Math.max(1, Number(expiresInHours) || 168) : null,
          }),
        }
      );
      setCreatedPlainCode(res.plainCode);
      setLabel('');
      onNotify('success', 'Invitation code created. Copy it now — it is shown once.');
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to create invite code.');
    } finally {
      setCreating(false);
    }
  }

  async function handleRevokeCode(id: string) {
    try {
      await apiFetch(`/api/v1/admin/invite-codes/${id}/revoke`, { method: 'POST' });
      onNotify('success', 'Invitation code revoked.');
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Could not revoke code.');
    }
  }

  async function handleConfirmDeleteCode() {
    if (!deleteCodeTarget) return;
    setDeletingCode(true);
    try {
      await apiFetch(`/api/v1/admin/invite-codes/${deleteCodeTarget.id}`, { method: 'DELETE' });
      onNotify('success', `Invitation code "${deleteCodeTarget.label}" removed.`);
      setDeleteCodeTarget(null);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Could not remove invitation code.');
    } finally {
      setDeletingCode(false);
    }
  }

  async function handleConfirmRevokeDevice() {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      await apiFetch(`/api/v1/admin/devices/${revokeTarget.id}/revoke`, {
        method: 'POST',
        body: JSON.stringify({
          reason: revokeReason.trim() || 'Removed by admin',
          releaseQuota,
        }),
      });
      onNotify(
        'success',
        `Device removed${releaseQuota ? ' and invite quota released' : ''}. Active sessions revoked immediately.`
      );
      setRevokeTarget(null);
      setReleaseQuota(false);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to remove device.');
    } finally {
      setRevoking(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Create Device Invitation Code */}
      <section className="bg-[#131417] border border-[#22242A] rounded-[6px] p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#93C5FD]" />
            <h2 className="text-[14px] font-semibold text-[#F4F4F5]">Device Invitation Codes</h2>
          </div>
          <button
            type="button"
            onClick={loadAll}
            className="h-8 px-3 text-[12px] bg-[#0B0C0E] hover:bg-[#1A1C21] border border-[#22242A] rounded-[4px] flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        <form onSubmit={handleCreateInvite} className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Label (e.g. Ali phone)"
            className="h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B]"
          />
          <input
            type="number"
            min={1}
            max={500}
            value={maxDevices}
            onChange={(e) => setMaxDevices(e.target.value)}
            placeholder="Max devices"
            className="h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA]"
          />
          <input
            type="number"
            min={1}
            max={8760}
            value={expiresInHours}
            onChange={(e) => setExpiresInHours(e.target.value)}
            placeholder="Expires (hrs)"
            className="h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA]"
          />
          <button
            type="submit"
            disabled={creating}
            className="h-9 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px] flex items-center justify-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            {creating ? 'Creating...' : 'Create Code'}
          </button>
        </form>

        {createdPlainCode && (
          <div className="p-3 rounded-[4px] bg-[#22C55E]/10 border border-[#22C55E]/30 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[12px] text-[#4ADE80]">
              Copy now (shown once):{' '}
              <span className="font-mono font-semibold text-[#F4F4F5] ml-1">{createdPlainCode}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(createdPlainCode).catch(() => {});
                onNotify('success', 'Copied invitation code.');
              }}
              className="h-7 px-2.5 text-[11px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] flex items-center gap-1"
            >
              <Copy className="w-3 h-3" />
              Copy
            </button>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-[12px] border-collapse">
            <thead>
              <tr className="text-left text-[#8E929E] border-b border-[#22242A]">
                <th className="py-2 pr-3 font-medium">Label</th>
                <th className="py-2 pr-3 font-medium">Hint</th>
                <th className="py-2 pr-3 font-medium">Quota</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 pr-3 font-medium">Expires</th>
                <th className="py-2 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#22242A]">
              {codes.map((c) => (
                <tr key={c.id}>
                  <td className="py-2.5 pr-3 text-[#F4F4F5]">{c.label}</td>
                  <td className="py-2.5 pr-3 font-mono text-[#A1A5B0]">••••{c.codeHint}</td>
                  <td className="py-2.5 pr-3 font-mono tabular-nums text-[#F4F4F5]">
                    {c.usedCount} / {c.maxDevices}
                  </td>
                  <td className="py-2.5 pr-3">
                    <StatusTag
                      label={c.isActive ? 'ACTIVE' : 'REVOKED'}
                      tone={c.isActive ? 'success' : 'danger'}
                    />
                  </td>
                  <td className="py-2.5 pr-3 text-[#8E929E] font-mono">
                    {c.expiresAt ? formatTimestamp(c.expiresAt) : 'Never'}
                  </td>
                  <td className="py-2.5 text-right">
                    <div className="inline-flex items-center justify-end gap-2">
                      {c.isActive && (
                        <button
                          type="button"
                          onClick={() => handleRevokeCode(c.id)}
                          className="text-[11px] text-[#FBBF24] hover:underline"
                        >
                          Revoke
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setDeleteCodeTarget(c)}
                        className="h-7 px-2 text-[11px] text-[#F87171] border border-[#EF4444]/30 hover:bg-[#EF4444]/10 rounded-[4px] inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" />
                        Remove
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {codes.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-4 text-center text-[#8E929E]">
                    No device invitation codes yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Registered Devices */}
      <section className="bg-[#131417] border border-[#22242A] rounded-[6px] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-[#93C5FD]" />
            <h2 className="text-[14px] font-semibold text-[#F4F4F5]">Registered Devices</h2>
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#52525B] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search user or device ID"
              className="h-8 pl-8 pr-3 w-[220px] text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B]"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-[12px] border-collapse">
            <thead>
              <tr className="text-left text-[#8E929E] border-b border-[#22242A]">
                <th className="py-2 pr-3 font-medium">Customer</th>
                <th className="py-2 pr-3 font-medium">Device</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 pr-3 font-medium">Last Seen</th>
                <th className="py-2 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#22242A]">
              {devices.map((d) => (
                <tr key={d.id}>
                  <td className="py-2.5 pr-3">
                    <div className="text-[#F4F4F5] font-medium">{d.customerName}</div>
                    <div className="text-[11px] text-[#8E929E]">{d.customerContact}</div>
                  </td>
                  <td className="py-2.5 pr-3">
                    <div className="text-[#D4D6DC]">{d.deviceLabel}</div>
                    <div className="text-[11px] font-mono text-[#71717A] truncate max-w-[200px]">
                      {d.deviceId}
                    </div>
                  </td>
                  <td className="py-2.5 pr-3">
                    <StatusTag
                      label={d.status}
                      tone={d.status === 'ACTIVE' ? 'success' : 'danger'}
                    />
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-[#8E929E]">
                    {formatTimestamp(d.lastSeenAt)}
                  </td>
                  <td className="py-2.5 text-right">
                    {d.status === 'ACTIVE' && (
                      <button
                        type="button"
                        onClick={() => {
                          setRevokeTarget(d);
                          setRevokeReason('Removed by admin');
                          setReleaseQuota(false);
                        }}
                        className="h-7 px-2.5 text-[11px] text-[#F87171] border border-[#EF4444]/30 hover:bg-[#EF4444]/10 rounded-[4px] inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" />
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {devices.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-4 text-center text-[#8E929E]">
                    No registered devices found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Device Audit Logs (60-day TTL) */}
      <section className="bg-[#131417] border border-[#22242A] rounded-[6px] p-5">
        <h3 className="text-[13px] font-semibold text-[#F4F4F5] mb-3">
          Recent Device Audit Logs (60-day retention)
        </h3>
        <div className="space-y-1.5 max-h-[260px] overflow-y-auto">
          {logs.map((l) => (
            <div
              key={l.id}
              className="text-[11px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] px-3 py-2 flex flex-wrap items-center justify-between gap-2"
            >
              <span className="text-[#93C5FD]">{l.action}</span>
              <span className="text-[#A1A5B0] truncate">{l.deviceId || l.inviteCodeId || '-'}</span>
              <span className="text-[#71717A]">{formatTimestamp(l.createdAt)}</span>
            </div>
          ))}
          {logs.length === 0 && <div className="text-[12px] text-[#8E929E]">No device audit events yet.</div>}
        </div>
      </section>

      {/* Revoke confirmation modal */}
      {revokeTarget && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#131417] border border-[#22242A] rounded-[6px] p-5 w-full max-w-[400px] space-y-4">
            <h3 className="text-[15px] font-semibold text-[#F4F4F5]">Remove Device</h3>
            <p className="text-[12px] text-[#A1A5B0]">
              Immediately revoke access for <span className="text-[#F4F4F5]">{revokeTarget.customerName}</span> on{' '}
              <span className="font-mono text-[#D4D6DC]">{revokeTarget.deviceLabel}</span>.
            </p>
            <div>
              <label className="block text-[11px] text-[#8E929E] mb-1">Reason</label>
              <input
                type="text"
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
                className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#FAFAFA]"
              />
            </div>
            <label className="flex items-center gap-2 text-[12px] text-[#D4D6DC]">
              <input
                type="checkbox"
                checked={releaseQuota}
                onChange={(e) => setReleaseQuota(e.target.checked)}
              />
              Release invitation code quota (-1 usedCount)
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRevokeTarget(null)}
                className="h-8 px-3 text-[12px] border border-[#22242A] rounded-[4px] text-[#A1A5B0]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={revoking}
                onClick={handleConfirmRevokeDevice}
                className="h-8 px-3 text-[12px] font-medium bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-50 text-white rounded-[4px]"
              >
                {revoking ? 'Removing...' : 'Remove Device'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete invitation code confirmation modal */}
      {deleteCodeTarget && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#131417] border border-[#22242A] rounded-[6px] p-5 w-full max-w-[400px] space-y-4">
            <h3 className="text-[15px] font-semibold text-[#F4F4F5]">Remove Invitation Code</h3>
            <p className="text-[12px] text-[#A1A5B0]">
              Permanently remove <span className="text-[#F4F4F5] font-medium">{deleteCodeTarget.label}</span>{' '}
              (<span className="font-mono text-[#D4D6DC]">••••{deleteCodeTarget.codeHint}</span>)?
              Devices already registered with this code will keep working.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteCodeTarget(null)}
                className="h-8 px-3 text-[12px] border border-[#22242A] rounded-[4px] text-[#A1A5B0]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingCode}
                onClick={handleConfirmDeleteCode}
                className="h-8 px-3 text-[12px] font-medium bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-50 text-white rounded-[4px]"
              >
                {deletingCode ? 'Removing...' : 'Remove Code'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
