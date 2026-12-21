import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { apiFetch, ApiError, apiUrl, formatTimestamp, getAuthHeaders } from '../../lib/api';
import type { AuditLogEntry } from '../../types/portal';
import { StatusTag } from '../StatusTag';

interface AdminAuditLogsProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

export function AdminAuditLogs({ onNotify }: AdminAuditLogsProps) {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const pageSize = 25;

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ page: number; total: number; logs: AuditLogEntry[] }>(
        `/api/v1/admin/audit-logs?page=${page}&pageSize=${pageSize}`
      );
      setLogs(res.logs);
      setTotal(res.total);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, [page, onNotify]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  async function handleExport(format: 'csv' | 'json') {
    try {
      const res = await fetch(apiUrl(`/api/v1/admin/export/audit-logs?format=${format}`), {
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest', ...getAuthHeaders() },
      });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `audit-logs.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify('success', `Exported audit logs (${format.toUpperCase()}).`);
    } catch {
      onNotify('error', 'Failed to export audit logs.');
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <section className="bg-[#18181B] border border-[#27272A] rounded-[6px] overflow-hidden">
      <div className="p-4 border-b border-[#27272A] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold">Audit Logs</h2>
          <p className="text-[12px] text-[#71717A] mt-0.5">
            Append-only security and operations trail ({total} entries).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleExport('csv')}
            className="h-8 px-2.5 text-[12px] text-[#A1A1AA] hover:text-[#FAFAFA] border border-[#27272A] rounded-[4px] flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            CSV
          </button>
          <button
            type="button"
            onClick={() => handleExport('json')}
            className="h-8 px-2.5 text-[12px] text-[#A1A1AA] hover:text-[#FAFAFA] border border-[#27272A] rounded-[4px] flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            JSON
          </button>
          <button
            type="button"
            onClick={() => loadLogs()}
            className="h-8 px-2.5 text-[12px] text-[#A1A1AA] hover:text-[#FAFAFA] border border-[#27272A] rounded-[4px] flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[#27272A] text-[11px] font-medium text-[#71717A]">
              <th className="py-2.5 px-4">Timestamp</th>
              <th className="py-2.5 px-3">Actor</th>
              <th className="py-2.5 px-3">Action</th>
              <th className="py-2.5 px-3">Entity</th>
              <th className="py-2.5 px-4">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#27272A] text-[12px]">
            {loading ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-[#71717A]">
                  Loading audit logs...
                </td>
              </tr>
            ) : logs.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-[#71717A]">
                  No audit events recorded yet.
                </td>
              </tr>
            ) : (
              logs.map((entry) => (
                <tr key={entry.id} className="hover:bg-[#1F1F23]">
                  <td className="py-2.5 px-4 font-mono text-[#71717A] tabular-nums whitespace-nowrap">
                    {formatTimestamp(entry.createdAt)}
                  </td>
                  <td className="py-2.5 px-3">
                    <StatusTag
                      label={entry.actorType}
                      tone={
                        entry.actorType === 'ADMIN'
                          ? 'accent'
                          : entry.actorType === 'SYSTEM'
                            ? 'warning'
                            : 'neutral'
                      }
                    />
                  </td>
                  <td className="py-2.5 px-3 font-mono text-[#FAFAFA]">{entry.action}</td>
                  <td className="py-2.5 px-3 font-mono text-[#A1A1AA]">
                    {entry.entityType} · {entry.entityId.slice(0, 8)}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-[11px] text-[#71717A] max-w-[360px] truncate">
                    {Object.keys(entry.metadata).length > 0 ? JSON.stringify(entry.metadata) : '-'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="p-3 border-t border-[#27272A] flex items-center justify-between text-[12px] text-[#A1A1AA]">
        <span className="font-mono tabular-nums">
          Page {page} of {totalPages}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="h-7 px-2.5 border border-[#27272A] rounded-[4px] disabled:opacity-40 hover:text-[#FAFAFA]"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="h-7 px-2.5 border border-[#27272A] rounded-[4px] disabled:opacity-40 hover:text-[#FAFAFA]"
          >
            Next
          </button>
        </div>
      </div>
    </section>
  );
}
