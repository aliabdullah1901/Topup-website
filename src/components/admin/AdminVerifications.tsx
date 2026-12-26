import { useMemo, useState } from 'react';
import { RefreshCw, Search, X, Zap } from 'lucide-react';
import { apiFetch, ApiError, formatPkr, formatTimestamp } from '../../lib/api';
import type { AdminOrder, PendingTopup } from '../../types/portal';
import { formatLabel, StatusTag } from '../StatusTag';

interface AdminVerificationsProps {
  pendingOrders: AdminOrder[];
  pendingTopups: PendingTopup[];
  loading: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (tone: 'success' | 'error', text: string) => void;
  onOpenDirectOrder?: () => void;
}

type VerifyTab = 'orders' | 'topups';

export function AdminVerifications({
  pendingOrders,
  pendingTopups,
  loading,
  onRefresh,
  onNotify,
  onOpenDirectOrder,
}: AdminVerificationsProps) {
  const [tab, setTab] = useState<VerifyTab>('orders');
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmState, setConfirmState] = useState<{ id: string; action: 'approve' | 'reject' } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  async function executeOrderAction(orderId: string, action: 'approve' | 'reject') {
    if (busyId) return;
    setBusyId(orderId);
    try {
      await apiFetch(`/api/v1/admin/verifications/orders/${orderId}/${action}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setConfirmState(null);
      onNotify('success', `Order payment ${action === 'approve' ? 'approved' : 'rejected'}.`);
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Action failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function executeTopupAction(tx: PendingTopup, action: 'approve' | 'reject') {
    if (busyId) return;
    setBusyId(tx.id);
    try {
      await apiFetch(`/api/v1/admin/verifications/topups/${tx.id}/${action}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setConfirmState(null);
      const label = tx.type === 'PAYMENT_CLEAR' ? 'Payment clear' : 'Balance deposit';
      onNotify(
        'success',
        action === 'approve'
          ? `${label} approved${tx.type === 'PAYMENT_CLEAR' ? ' and balance cleared' : ' and wallet credited'}.`
          : `${label} rejected.`
      );
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Action failed.');
    } finally {
      setBusyId(null);
    }
  }

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return pendingOrders;
    return pendingOrders.filter(
      (o) =>
        o.orderCode.toLowerCase().includes(q) ||
        o.customerName.toLowerCase().includes(q) ||
        o.packageName.toLowerCase().includes(q) ||
        o.playerId.toLowerCase().includes(q) ||
        (o.playerNickname || '').toLowerCase().includes(q) ||
        (o.paymentRef || '').toLowerCase().includes(q) ||
        (o.paymentMethodName || '').toLowerCase().includes(q)
    );
  }, [pendingOrders, searchQuery]);

  const filteredTopups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return pendingTopups;
    return pendingTopups.filter(
      (tx) =>
        tx.customerName.toLowerCase().includes(q) ||
        tx.customerContact.toLowerCase().includes(q) ||
        tx.paymentRef.toLowerCase().includes(q) ||
        (tx.paymentMethodName || '').toLowerCase().includes(q)
    );
  }, [pendingTopups, searchQuery]);

  return (
    <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
      <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-5 border-b border-transparent">
          <button
            type="button"
            onClick={() => {
              setTab('orders');
              setConfirmState(null);
            }}
            className={`pb-1 text-[13px] font-medium border-b-2 transition-colors whitespace-nowrap ${
              tab === 'orders'
                ? 'border-[#2563EB] text-[#F4F4F5]'
                : 'border-transparent text-[#8E929E] hover:text-[#F4F4F5]'
            }`}
          >
            Order Payments ({pendingOrders.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('topups');
              setConfirmState(null);
            }}
            className={`pb-1 text-[13px] font-medium border-b-2 transition-colors whitespace-nowrap ${
              tab === 'topups'
                ? 'border-[#2563EB] text-[#F4F4F5]'
                : 'border-transparent text-[#8E929E] hover:text-[#F4F4F5]'
            }`}
          >
            Deposits & Payment Clears ({pendingTopups.length})
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative w-52">
            <Search className="w-3.5 h-3.5 text-[#8E929E] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search customer or ref..."
              className="w-full h-8 pl-8 pr-7 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8E929E] hover:text-[#F4F4F5]"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => onRefresh()}
            className="h-8 px-2.5 text-[12px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[4px] flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          {onOpenDirectOrder && (
            <button
              type="button"
              onClick={onOpenDirectOrder}
              className="h-8 px-3 text-[12px] font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-[4px] flex items-center gap-1.5 whitespace-nowrap"
            >
              <Zap className="w-3.5 h-3.5" />
              Place Direct Order
            </button>
          )}
        </div>
      </div>

      {tab === 'orders' ? (
        <>
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#22242A] text-[11px] font-medium text-[#8E929E]">
                  <th className="py-2.5 px-4">Order</th>
                  <th className="py-2.5 px-3">Customer</th>
                  <th className="py-2.5 px-3">Product & Player ID</th>
                  <th className="py-2.5 px-3 text-right">Amount (PKR)</th>
                  <th className="py-2.5 px-3">Payment Option & Ref</th>
                  <th className="py-2.5 px-3">Receipt</th>
                  <th className="py-2.5 px-3">Submitted</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#22242A] text-[13px]">
                {loading ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-[#8E929E]">
                      Loading pending approvals...
                    </td>
                  </tr>
                ) : filteredOrders.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-[#8E929E]">
                      No order payments waiting for approval.
                    </td>
                  </tr>
                ) : (
                  filteredOrders.map((o) => {
                    const isConfirming = confirmState?.id === o.id;
                    return (
                      <tr key={o.id} className="hover:bg-[#1A1C21]">
                        <td className="py-2.5 px-4 font-mono text-[12px] text-[#F4F4F5]">{o.orderCode}</td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-[#F4F4F5]">{o.customerName}</div>
                          <div className="text-[11px] text-[#8E929E] font-mono">{o.customerContact}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="text-[#F4F4F5]">{o.packageName}</div>
                          <div className="text-[11px] text-[#8E929E] font-mono">PID: {o.playerId}</div>
                          {o.playerNickname && (
                            <div className="text-[11px] text-[#4ADE80]">Player: {o.playerNickname}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#F4F4F5]">
                          {formatPkr(o.unitPriceSnapshot)}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="text-[12px] text-[#F4F4F5]">
                            {o.paymentMethodName ||
                              (o.paymentMethod === 'DIRECT_PAYMENT_VERIFY'
                                ? 'Direct Transfer'
                                : formatLabel(o.paymentMethod))}
                          </div>
                          <div className="font-mono text-[11px] text-[#FBBF24]">{o.paymentRef || '—'}</div>
                          {o.refundStatus === 'REFUNDED' ? (
                            <div className="text-[10.5px] font-mono text-[#4ADE80] mt-0.5">
                              Refunded {formatPkr(o.refundedUsd || o.unitPriceSnapshot)}
                            </div>
                          ) : o.refundStatus === 'NEEDS_MANUAL_CHECK' ? (
                            <div className="text-[10.5px] font-mono text-[#F87171] mt-0.5">
                              Refund: Needs Manual Check
                            </div>
                          ) : null}
                        </td>
                        <td className="py-2.5 px-3">
                          {o.screenshotUrl ? (
                            <button
                              type="button"
                              onClick={() => setLightboxUrl(o.screenshotUrl!)}
                              className="inline-flex items-center gap-1.5 text-[11px] text-[#60A5FA] hover:underline"
                            >
                              <img
                                src={o.screenshotUrl}
                                alt="Order payment proof"
                                className="w-9 h-9 object-cover rounded-[3px] border border-[#22242A] bg-[#0B0C0E]"
                              />
                              <span>View</span>
                            </button>
                          ) : (
                            <span className="text-[11px] text-[#5E626E]">None</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[12px] text-[#8E929E] tabular-nums">
                          {formatTimestamp(o.createdAt)}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          {isConfirming ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busyId === o.id}
                                onClick={() => executeOrderAction(o.id, confirmState.action)}
                                className={`px-2.5 py-1 text-[11px] font-medium rounded-[4px] text-white ${
                                  confirmState.action === 'approve'
                                    ? 'bg-[#16A34A] hover:bg-[#15803D]'
                                    : 'bg-[#DC2626] hover:bg-[#B91C1C]'
                                }`}
                              >
                                {confirmState.action === 'approve' ? 'Confirm Approve' : 'Confirm Reject'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmState(null)}
                                className="px-2 py-1 text-[11px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busyId === o.id}
                                onClick={() => setConfirmState({ id: o.id, action: 'approve' })}
                                className="px-2.5 py-1 text-[11px] font-medium rounded-[4px] border border-[#22C55E]/35 text-[#4ADE80] hover:bg-[#22C55E]/10 disabled:opacity-50"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                disabled={busyId === o.id}
                                onClick={() => setConfirmState({ id: o.id, action: 'reject' })}
                                className="px-2.5 py-1 text-[11px] font-medium rounded-[4px] border border-[#EF4444]/35 text-[#F87171] hover:bg-[#EF4444]/10 disabled:opacity-50"
                              >
                                Reject
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="md:hidden divide-y divide-[#22242A]">
            {loading ? (
              <div className="py-10 text-center text-[13px] text-[#8E929E]">Loading pending approvals...</div>
            ) : filteredOrders.length === 0 ? (
              <div className="py-10 text-center text-[13px] text-[#8E929E]">
                No order payments waiting for approval.
              </div>
            ) : (
              filteredOrders.map((o) => {
                const isConfirming = confirmState?.id === o.id;
                return (
                  <div key={o.id} className="p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-[#F4F4F5] truncate">{o.packageName}</div>
                        <div className="text-[11px] text-[#8E929E] font-mono">
                          {o.orderCode} · {o.customerName}
                        </div>
                      </div>
                      <span className="text-[13px] font-mono tabular-nums font-semibold text-[#F4F4F5] shrink-0">
                        {formatPkr(o.unitPriceSnapshot)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11.5px] font-mono text-[#A1A5B0]">
                      <span className="truncate">PID: {o.playerId}</span>
                      <span className="text-[#FBBF24] truncate">{o.paymentRef || 'No ref'}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[11px] text-[#8E929E]">{formatTimestamp(o.createdAt)}</div>
                      {o.screenshotUrl && (
                        <button
                          type="button"
                          onClick={() => setLightboxUrl(o.screenshotUrl!)}
                          className="text-[12px] text-[#60A5FA] font-medium"
                        >
                          View Receipt
                        </button>
                      )}
                    </div>
                    {isConfirming ? (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          disabled={busyId === o.id}
                          onClick={() => executeOrderAction(o.id, confirmState.action)}
                          className={`h-10 text-[12px] font-medium rounded-[4px] text-white ${
                            confirmState.action === 'approve' ? 'bg-[#16A34A]' : 'bg-[#DC2626]'
                          }`}
                        >
                          {confirmState.action === 'approve' ? 'Confirm Approve' : 'Confirm Reject'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmState(null)}
                          className="h-10 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setConfirmState({ id: o.id, action: 'approve' })}
                          className="h-10 text-[12px] font-medium rounded-[4px] border border-[#22C55E]/40 text-[#4ADE80] bg-[#22C55E]/8"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmState({ id: o.id, action: 'reject' })}
                          className="h-10 text-[12px] font-medium rounded-[4px] border border-[#EF4444]/40 text-[#FCA5A5] bg-[#EF4444]/8"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </>
      ) : (
        <>
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#22242A] text-[11px] font-medium text-[#8E929E]">
                  <th className="py-2.5 px-4">Customer</th>
                  <th className="py-2.5 px-3">Request Type</th>
                  <th className="py-2.5 px-3">Account</th>
                  <th className="py-2.5 px-3 text-right">Amount (PKR)</th>
                  <th className="py-2.5 px-3">Reference / TID</th>
                  <th className="py-2.5 px-3">Receipt</th>
                  <th className="py-2.5 px-3">Submitted</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#22242A] text-[13px]">
                {loading ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-[#8E929E]">
                      Loading payment requests...
                    </td>
                  </tr>
                ) : filteredTopups.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-[#8E929E]">
                      No deposits or payment clear requests pending.
                    </td>
                  </tr>
                ) : (
                  filteredTopups.map((tx) => {
                    const isConfirming = confirmState?.id === tx.id;
                    const isClear = tx.type === 'PAYMENT_CLEAR';
                    return (
                      <tr key={tx.id} className="hover:bg-[#1A1C21]">
                        <td className="py-2.5 px-4">
                          <div className="font-medium text-[#F4F4F5]">{tx.customerName}</div>
                          <div className="text-[11px] text-[#8E929E] font-mono">{tx.customerContact}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          <StatusTag
                            label={isClear ? 'Payment Clear' : 'Wallet Deposit'}
                            tone={isClear ? 'accent' : 'warning'}
                          />
                        </td>
                        <td className="py-2.5 px-3 text-[12px] text-[#A1A5B0]">
                          <div>{formatLabel(tx.customerType)}</div>
                          {tx.paymentMethodName && (
                            <div className="text-[11px] text-[#F4F4F5] mt-0.5">{tx.paymentMethodName}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-[#F4F4F5]">
                          {formatPkr(tx.amount)}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[12px] text-[#FBBF24]">{tx.paymentRef}</td>
                        <td className="py-2.5 px-3">
                          {tx.screenshotUrl ? (
                            <button
                              type="button"
                              onClick={() => setLightboxUrl(tx.screenshotUrl!)}
                              className="inline-flex items-center gap-1.5 text-[11px] text-[#60A5FA] hover:underline"
                            >
                              <img
                                src={tx.screenshotUrl}
                                alt="Payment proof"
                                className="w-9 h-9 object-cover rounded-[3px] border border-[#22242A] bg-[#0B0C0E]"
                              />
                              <span>View</span>
                            </button>
                          ) : (
                            <span className="text-[11px] text-[#5E626E]">None</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[12px] text-[#8E929E] tabular-nums">
                          {formatTimestamp(tx.createdAt)}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          {isConfirming ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busyId === tx.id}
                                onClick={() => executeTopupAction(tx, confirmState.action)}
                                className={`px-2.5 py-1 text-[11px] font-medium rounded-[4px] text-white ${
                                  confirmState.action === 'approve'
                                    ? 'bg-[#16A34A] hover:bg-[#15803D]'
                                    : 'bg-[#DC2626] hover:bg-[#B91C1C]'
                                }`}
                              >
                                {confirmState.action === 'approve' ? 'Confirm Approve' : 'Confirm Reject'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmState(null)}
                                className="px-2 py-1 text-[11px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busyId === tx.id}
                                onClick={() => setConfirmState({ id: tx.id, action: 'approve' })}
                                className="px-2.5 py-1 text-[11px] font-medium rounded-[4px] border border-[#22C55E]/35 text-[#4ADE80] hover:bg-[#22C55E]/10 disabled:opacity-50"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                disabled={busyId === tx.id}
                                onClick={() => setConfirmState({ id: tx.id, action: 'reject' })}
                                className="px-2.5 py-1 text-[11px] font-medium rounded-[4px] border border-[#EF4444]/35 text-[#F87171] hover:bg-[#EF4444]/10 disabled:opacity-50"
                              >
                                Reject
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="md:hidden divide-y divide-[#22242A]">
            {loading ? (
              <div className="py-10 text-center text-[13px] text-[#8E929E]">Loading payment requests...</div>
            ) : filteredTopups.length === 0 ? (
              <div className="py-10 text-center text-[13px] text-[#8E929E]">
                No deposits or payment clear requests pending.
              </div>
            ) : (
              filteredTopups.map((tx) => {
                const isConfirming = confirmState?.id === tx.id;
                const isClear = tx.type === 'PAYMENT_CLEAR';
                return (
                  <div key={tx.id} className="p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-[#F4F4F5] truncate">{tx.customerName}</div>
                        <div className="text-[11px] text-[#8E929E] font-mono">
                          {isClear ? 'Payment Clear' : 'Wallet Deposit'} · {tx.paymentMethodName || formatLabel(tx.customerType)}
                        </div>
                      </div>
                      <span className="text-[13px] font-mono tabular-nums font-semibold text-[#F4F4F5] shrink-0">
                        {formatPkr(tx.amount)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11.5px] font-mono">
                      <span className="text-[#FBBF24] truncate">{tx.paymentRef || 'No ref'}</span>
                      {tx.screenshotUrl && (
                        <button
                          type="button"
                          onClick={() => setLightboxUrl(tx.screenshotUrl!)}
                          className="text-[12px] text-[#60A5FA] font-sans font-medium shrink-0"
                        >
                          View Receipt
                        </button>
                      )}
                    </div>
                    <div className="text-[11px] text-[#8E929E]">{formatTimestamp(tx.createdAt)}</div>
                    {isConfirming ? (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          disabled={busyId === tx.id}
                          onClick={() => executeTopupAction(tx, confirmState.action)}
                          className={`h-10 text-[12px] font-medium rounded-[4px] text-white ${
                            confirmState.action === 'approve' ? 'bg-[#16A34A]' : 'bg-[#DC2626]'
                          }`}
                        >
                          {confirmState.action === 'approve' ? 'Confirm Approve' : 'Confirm Reject'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmState(null)}
                          className="h-10 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setConfirmState({ id: tx.id, action: 'approve' })}
                          className="h-10 text-[12px] font-medium rounded-[4px] border border-[#22C55E]/40 text-[#4ADE80] bg-[#22C55E]/8"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmState({ id: tx.id, action: 'reject' })}
                          className="h-10 text-[12px] font-medium rounded-[4px] border border-[#EF4444]/40 text-[#FCA5A5] bg-[#EF4444]/8"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </>
      )}

      {lightboxUrl && (
        <div
          className="fixed inset-0 z-[60] bg-black/85 flex items-center justify-center p-6"
          onClick={() => setLightboxUrl(null)}
        >
          <div
            className="relative max-w-[90vw] max-h-[90vh] bg-[#131417] border border-[#22242A] rounded-[6px] p-3"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              aria-label="Close receipt preview"
              className="absolute -top-3 -right-3 w-7 h-7 rounded-full bg-[#131417] border border-[#22242A] text-[#F4F4F5] flex items-center justify-center hover:bg-[#1A1C21]"
            >
              <X className="w-4 h-4" />
            </button>
            <img
              src={lightboxUrl}
              alt="Payment receipt"
              className="max-w-[82vw] max-h-[82vh] object-contain rounded-[4px]"
            />
          </div>
        </div>
      )}
    </section>
  );
}
