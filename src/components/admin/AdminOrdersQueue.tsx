import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { CreditCard, Download, ImagePlus, MessageSquare, QrCode, RefreshCw, Search, Send, X } from 'lucide-react';
import { apiFetch, ApiError, apiUrl, formatPkr, formatTimestamp, formatUsd, getAuthHeaders } from '../../lib/api';
import type {
  AdminOrder,
  OrderMessage,
  OrderStatus,
  PaymentMethodRecord,
  RoutingMode,
} from '../../types/portal';
import { formatLabel, orderStatusTone, paymentStatusTone, StatusTag } from '../StatusTag';

interface AdminOrdersQueueProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
  onSyncPendingCount: () => void;
}

type RouteFilter =
  | 'MANUAL_DASHBOARD'
  | 'ALL'
  | 'AUTO_BEST_PRICE'
  | 'AUTO_PROVIDER'
  | 'FALLBACK_CHAIN';

const ROUTE_TABS: Array<{ key: RouteFilter; label: string }> = [
  { key: 'MANUAL_DASHBOARD', label: 'Manual Queue' },
  { key: 'ALL', label: 'All Orders' },
  { key: 'AUTO_BEST_PRICE', label: 'Auto Best' },
  { key: 'AUTO_PROVIDER', label: 'Auto Fixed' },
  { key: 'FALLBACK_CHAIN', label: 'Fallback' },
];

export function AdminOrdersQueue({ onNotify, onSyncPendingCount }: AdminOrdersQueueProps) {
  const [routeFilter, setRouteFilter] = useState<RouteFilter>('MANUAL_DASHBOARD');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [noteModalOrder, setNoteModalOrder] = useState<{
    order: AdminOrder;
    targetStatus: OrderStatus;
    notes: string;
    deliveryCodesText: string;
  } | null>(null);
  const [overrideConfirm, setOverrideConfirm] = useState<{
    orderId: string;
    orderCode: string;
    reason: string;
  } | null>(null);

  const [chatOrder, setChatOrder] = useState<AdminOrder | null>(null);
  const [messages, setMessages] = useState<OrderMessage[]>([]);
  const [loadingChat, setLoadingChat] = useState(false);
  const [chatText, setChatText] = useState('');
  const [reqAmountPkr, setReqAmountPkr] = useState('');
  const [qrUrl, setQrUrl] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodRecord[]>([]);
  const [ragnerQrPreview, setRagnerQrPreview] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (routeFilter !== 'ALL') params.set('routing_target', routeFilter);
      if (statusFilter !== 'ALL' && statusFilter !== 'NEEDS_VERIFICATION' && statusFilter !== 'VERIFIED_COMPLETED' && statusFilter !== 'MANUAL_COMPLETED') {
        params.set('order_status', statusFilter);
      } else if (statusFilter === 'NEEDS_VERIFICATION') {
        params.set('order_status', 'MANUAL_PROCESSING');
      } else if (statusFilter === 'VERIFIED_COMPLETED' || statusFilter === 'MANUAL_COMPLETED') {
        params.set('order_status', 'COMPLETED');
      }

      const res = await apiFetch<{ orders: AdminOrder[] }>(`/api/v1/admin/orders?${params.toString()}`);
      setOrders(res.orders);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to load orders.');
    } finally {
      setLoading(false);
    }
  }, [routeFilter, statusFilter, onNotify]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  const loadPaymentMethods = useCallback(async () => {
    try {
      const res = await apiFetch<{ paymentMethods: PaymentMethodRecord[] }>('/api/v1/admin/payment-methods');
      setPaymentMethods(res.paymentMethods.filter((m) => m.isActive));
    } catch {
      setPaymentMethods([]);
    }
  }, []);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const messagesSnapRef = useRef<string>('');
  const activeChatOrderId = chatOrder?.id || null;

  useEffect(() => {
    messagesSnapRef.current = messages.map((m) => m.id).join('|');
  }, [messages]);

  useEffect(() => {
    if (!activeChatOrderId) return;
    let cancelled = false;
    let fetching = false;

    const refreshQuietly = async () => {
      if (cancelled || fetching || document.hidden) return;
      fetching = true;
      try {
        const res = await apiFetch<{ messages: OrderMessage[] }>(
          `/api/v1/admin/orders/${activeChatOrderId}/messages`
        );
        if (cancelled) return;
        const next = res.messages || [];
        const nextSnap = next.map((m) => m.id).join('|');
        if (nextSnap !== messagesSnapRef.current) {
          messagesSnapRef.current = nextSnap;
          setMessages(next);
          window.setTimeout(() => {
            chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
          }, 50);
        }
      } catch {
        // Silent retry on next poll tick
      } finally {
        fetching = false;
      }
    };

    const timer = window.setInterval(refreshQuietly, 3000);
    const onVisibility = () => {
      if (!document.hidden) refreshQuietly();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [activeChatOrderId]);

  const openChatDrawer = useCallback(
    async (order: AdminOrder) => {
      setChatOrder(order);
      setMessages([]);
      messagesSnapRef.current = '';
      setChatText('');
      setReqAmountPkr('');
      setQrUrl('');
      setRagnerQrPreview(null);
      setLoadingChat(true);
      loadPaymentMethods();
      try {
        const res = await apiFetch<{ messages: OrderMessage[] }>(`/api/v1/admin/orders/${order.id}/messages`);
        const list = res.messages || [];
        messagesSnapRef.current = list.map((m) => m.id).join('|');
        setMessages(list);
        window.setTimeout(() => {
          chatEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
        }, 50);
      } catch (err) {
        onNotify('error', err instanceof ApiError ? err.message : 'Failed to load messages.');
      } finally {
        setLoadingChat(false);
      }
    },
    [loadPaymentMethods, onNotify]
  );

  function handleQrUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      onNotify('error', 'Upload a PNG, JPG, WebP, or GIF image.');
      return;
    }
    if (file.size > 1_500_000) {
      onNotify('error', 'QR image must be smaller than 1.5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result !== 'string') return;
      const dataUrl = reader.result;
      try {
        const res = await apiFetch<{ url: string }>('/api/v1/admin/upload-image', {
          method: 'POST',
          body: JSON.stringify({ dataUrl, fileName: 'order-qr', folder: '/topupstore/qr' }),
        });
        setQrUrl(res.url);
      } catch {
        setQrUrl(dataUrl);
      }
    };
    reader.readAsDataURL(file);
  }

  function attachPaymentDetails() {
    if (paymentMethods.length === 0) {
      onNotify('error', 'Add active accounts in Payment Details first.');
      return;
    }
    const lines = paymentMethods.map(
      (m) =>
        `${m.name}: ${m.accountTitle} — ${m.accountNumber}${m.instructions ? ` (${m.instructions})` : ''}`
    );
    const amountLine = reqAmountPkr ? `Please send Rs. ${Number(reqAmountPkr).toLocaleString('en-US')} to:\n` : 'Payment options:\n';
    setChatText((prev) => (prev ? `${prev}\n\n${amountLine}${lines.join('\n')}` : `${amountLine}${lines.join('\n')}`));
    const firstQr = paymentMethods.find((m) => m.qrImageUrl)?.qrImageUrl;
    if (!qrUrl && firstQr) setQrUrl(firstQr);
  }

  async function handleSendMessage(e: FormEvent) {
    e.preventDefault();
    if (!chatOrder || !chatText.trim()) return;
    const requestedMinor = reqAmountPkr.trim() ? Math.round(Number(reqAmountPkr) * 100) : null;
    if (requestedMinor !== null && (!Number.isFinite(requestedMinor) || requestedMinor <= 0)) {
      onNotify('error', 'Enter a valid requested amount in PKR.');
      return;
    }

    setSendingMsg(true);
    try {
      const res = await apiFetch<{ message: OrderMessage }>(`/api/v1/admin/orders/${chatOrder.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          message: chatText.trim(),
          requestedAmount: requestedMinor,
          qrImageUrl: qrUrl.trim() || null,
        }),
      });
      setMessages((prev) => {
        if (prev.some((m) => m.id === res.message.id)) return prev;
        const next = [...prev, res.message];
        messagesSnapRef.current = next.map((m) => m.id).join('|');
        return next;
      });
      setChatText('');
      setReqAmountPkr('');
      setQrUrl('');
      onNotify('success', 'Message sent to customer.');
      window.setTimeout(() => {
        chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      }, 50);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to send message.');
    } finally {
      setSendingMsg(false);
    }
  }

  async function loadRagnerQr(orderId: string) {
    try {
      const res = await fetch(apiUrl(`/api/v1/admin/orders/${orderId}/qr-login/preview?v=1`), {
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest', ...getAuthHeaders() },
      });
      if (!res.ok) throw new Error('QR unavailable');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setRagnerQrPreview(url);
    } catch {
      onNotify('error', 'No login QR available for this order yet.');
    }
  }

  async function updateOrderStatus(
    orderId: string,
    orderStatus: OrderStatus,
    notes?: string,
    deliveryCodes?: string[]
  ) {
    setBusyId(orderId);
    try {
      await apiFetch(`/api/v1/admin/orders/${orderId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ orderStatus, notes, deliveryCodes }),
      });
      setNoteModalOrder(null);
      onNotify('success', `Order updated to ${formatLabel(orderStatus)}.`);
      await loadOrders();
      onSyncPendingCount();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to update order status.');
    } finally {
      setBusyId(null);
    }
  }

  async function dispatchToProvider(order: AdminOrder, forceOverride = false) {
    setBusyId(order.id);
    try {
      const res = await apiFetch<{ message: string }>(`/api/v1/admin/orders/${order.id}/dispatch`, {
        method: 'POST',
        body: JSON.stringify({ forceOverride }),
      });
      setOverrideConfirm(null);
      onNotify('success', res.message);
      await loadOrders();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PRICE_LOCK_TRIGGERED' && !forceOverride) {
        setOverrideConfirm({
          orderId: order.id,
          orderCode: order.orderCode,
          reason: err.message,
        });
      } else {
        onNotify('error', err instanceof ApiError ? err.message : 'Dispatch failed.');
        await loadOrders();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function syncProviderStatus(orderId: string) {
    setBusyId(orderId);
    try {
      const res = await apiFetch<{ message: string }>(`/api/v1/admin/orders/${orderId}/sync`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      onNotify('success', res.message);
      await loadOrders();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Sync failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleExport(format: 'csv' | 'json') {
    try {
      const res = await fetch(apiUrl(`/api/v1/admin/export/orders?format=${format}`), {
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest', ...getAuthHeaders() },
      });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `orders-reconciliation.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify('success', `Exported orders (${format.toUpperCase()}).`);
    } catch {
      onNotify('error', 'Failed to export orders.');
    }
  }

  function routeBadgeLabel(mode: RoutingMode): string {
    switch (mode) {
      case 'MANUAL_DASHBOARD':
        return 'Manual';
      case 'AUTO_BEST_PRICE':
        return 'Auto Best';
      case 'AUTO_PROVIDER':
        return 'Auto Fixed';
      case 'FALLBACK_CHAIN':
        return 'Fallback';
      case 'RAGNER_QUEUE':
        return 'Ragner';
      case 'TH_GAMER_QUEUE':
        return 'TH Gamers';
      case 'PRICE_CHECK_DEFAULT_RAGNER':
        return 'Price Check';
    }
  }

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orders.filter((o) => {
      if (statusFilter === 'NEEDS_VERIFICATION') {
        const isVerify =
          o.orderStatus === 'MANUAL_PROCESSING' &&
          (o.dispatchErrorCode === 'TIMEOUT_NEEDS_VERIFY' ||
            String(o.dispatchErrorCode || '').startsWith('HTTP_409') ||
            o.manualResolutionStatus === 'NEEDS_VERIFICATION');
        if (!isVerify) return false;
      } else if (statusFilter === 'VERIFIED_COMPLETED') {
        const isVerified =
          o.orderStatus === 'COMPLETED' &&
          (o.completionSource === 'AUTO_SYNC' ||
            o.completionSource === 'VERIFIED_VIA_SYNC' ||
            o.completionSource === 'DIRECT_DISPATCH');
        if (!isVerified) return false;
      } else if (statusFilter === 'MANUAL_COMPLETED') {
        if (o.orderStatus !== 'COMPLETED' || o.completionSource !== 'MANUAL_ADMIN') return false;
      }
      if (!q) return true;
      return (
        o.orderCode.toLowerCase().includes(q) ||
        o.customerName.toLowerCase().includes(q) ||
        o.packageName.toLowerCase().includes(q) ||
        o.playerId.toLowerCase().includes(q) ||
        (o.playerNickname || '').toLowerCase().includes(q) ||
        (o.paymentMethodName || '').toLowerCase().includes(q) ||
        (o.providerOrderId || '').toLowerCase().includes(q)
      );
    });
  }, [orders, searchQuery, statusFilter]);

  return (
    <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
      <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-5">
          {ROUTE_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setRouteFilter(t.key)}
              className={`pb-1 text-[13px] font-medium border-b-2 transition-colors whitespace-nowrap ${
                routeFilter === t.key
                  ? 'border-[#2563EB] text-[#F4F4F5]'
                  : 'border-transparent text-[#8E929E] hover:text-[#F4F4F5]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-52">
            <Search className="w-3.5 h-3.5 text-[#8E929E] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search order, customer, ID..."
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
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-8 px-2.5 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
          >
            <option value="ALL">All Statuses</option>
            <option value="PENDING_PAYMENT">Pending Payment</option>
            <option value="QUEUED">Queued</option>
            <option value="MANUAL_PROCESSING">Manual Processing</option>
            <option value="NEEDS_VERIFICATION">Needs Verification (Timeout / 409)</option>
            <option value="COMPLETED">Completed (All)</option>
            <option value="VERIFIED_COMPLETED">Verified Completed (Auto-Synced)</option>
            <option value="MANUAL_COMPLETED">Completed Manually</option>
            <option value="CANCELLED">Cancelled</option>
          </select>

          <button
            type="button"
            onClick={() => handleExport('csv')}
            className="h-8 px-2.5 text-[12px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[4px] flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            CSV
          </button>

          <button
            type="button"
            onClick={() => loadOrders()}
            className="h-8 px-2.5 text-[12px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[4px] flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[#22242A] text-[11px] font-medium text-[#8E929E]">
              <th className="py-2.5 px-4">Order</th>
              <th className="py-2.5 px-3">Customer</th>
              <th className="py-2.5 px-3">Product & Player ID</th>
              <th className="py-2.5 px-3">Mode</th>
              <th className="py-2.5 px-3 text-right">Amount</th>
              <th className="py-2.5 px-3">Status</th>
              <th className="py-2.5 px-3">Time</th>
              <th className="py-2.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#22242A] text-[13px]">
            {loading ? (
              <tr>
                <td colSpan={8} className="py-10 text-center text-[#8E929E]">
                  Loading orders...
                </td>
              </tr>
            ) : filteredOrders.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-10 text-center text-[#8E929E]">
                  {orders.length === 0 ? 'No orders in this queue.' : 'No orders match your search.'}
                </td>
              </tr>
            ) : (
              filteredOrders.map((o) => {
                const canMutate = o.orderStatus !== 'COMPLETED' && o.orderStatus !== 'CANCELLED';
                const dispatchState = o.dispatchState || 'PENDING';
                const isNeedsVerification =
                  o.orderStatus === 'MANUAL_PROCESSING' &&
                  (o.dispatchErrorCode === 'TIMEOUT_NEEDS_VERIFY' ||
                    String(o.dispatchErrorCode || '').startsWith('HTTP_409') ||
                    o.manualResolutionStatus === 'NEEDS_VERIFICATION');
                const isVerifiedAutoCompleted =
                  o.orderStatus === 'COMPLETED' &&
                  (o.completionSource === 'AUTO_SYNC' ||
                    o.completionSource === 'VERIFIED_VIA_SYNC' ||
                    o.completionSource === 'DIRECT_DISPATCH');
                const isManualCompleted =
                  o.orderStatus === 'COMPLETED' && o.completionSource === 'MANUAL_ADMIN';
                const canDispatch =
                  canMutate &&
                  o.paymentStatus === 'APPROVED' &&
                  o.routingTarget !== 'MANUAL_DASHBOARD' &&
                  !o.providerOrderId &&
                  dispatchState === 'PENDING';
                const canVerifyOrSync =
                  canMutate && (Boolean(o.providerOrderId) || isNeedsVerification);
                const attempts = Array.isArray(o.supplierAttempts) ? o.supplierAttempts : [];

                return (
                  <tr key={o.id} className="hover:bg-[#1A1C21]">
                    <td className="py-2.5 px-4">
                      <div className="font-mono text-[12px] text-[#F4F4F5]">{o.orderCode}</div>
                      {o.providerOrderId && (
                        <div className="font-mono text-[11px] text-[#60A5FA] mt-0.5">
                          Ref: {o.providerOrderId}
                        </div>
                      )}
                      {dispatchState === 'IN_FLIGHT' && (
                        <div className="font-mono text-[10px] text-[#FBBF24] mt-0.5">
                          LOCK: IN_FLIGHT ({o.dispatchedSupplier || '...'})
                        </div>
                      )}
                      {o.dispatchErrorCode && o.orderStatus !== 'COMPLETED' && (
                        <div
                          className={`font-mono text-[10px] mt-0.5 ${
                            o.dispatchErrorCode === 'TIMEOUT_NEEDS_VERIFY'
                              ? 'text-[#F87171] font-semibold'
                              : String(o.dispatchErrorCode).startsWith('HTTP_409')
                                ? 'text-[#FB923C] font-semibold'
                                : 'text-[#FBBF24]'
                          }`}
                        >
                          Code: {o.dispatchErrorCode}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-[#F4F4F5]">{o.customerName}</div>
                      <div className="text-[11px] text-[#8E929E]">
                        {o.customerType === 'REGULAR' ? 'Regular' : 'Prepaid'}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="text-[#F4F4F5]">{o.packageName}</div>
                      {o.playerId === 'REDEEM_CODE' ? (
                        <div className="text-[11px] text-[#60A5FA] font-medium">Redeem Code (No UID)</div>
                      ) : (
                        <div className="font-mono text-[11px] text-[#8E929E]">PID: {o.playerId}</div>
                      )}
                      {o.deliveryCodes && o.deliveryCodes.length > 0 && (
                        <div className="text-[11px] font-mono text-[#4ADE80] mt-0.5 max-w-[230px] truncate" title={o.deliveryCodes.join('\n')}>
                          Code{o.deliveryCodes.length > 1 ? `s (${o.deliveryCodes.length})` : ''}: {o.deliveryCodes[0]}
                        </div>
                      )}
                      {o.playerNickname && (
                        <div className="text-[11px] text-[#4ADE80]">Player: {o.playerNickname}</div>
                      )}
                      {attempts.length > 0 && (
                        <div className="mt-1 space-y-0.5 max-w-[270px]">
                          {attempts.map((a, idx) => {
                            const isResolvedSync = a.status === 'RESOLVED_BY_SYNC';
                            const isResolvedManual = a.status === 'RESOLVED_MANUALLY';
                            const toneClass =
                              a.status === 'SUCCESS' || isResolvedSync
                                ? 'text-[#4ADE80]'
                                : isResolvedManual
                                  ? 'text-[#60A5FA]'
                                  : a.status === 'UNKNOWN_TIMEOUT'
                                    ? 'text-[#F87171]'
                                    : 'text-[#FBBF24]';
                            const displayStatus = isResolvedSync
                              ? 'VERIFIED_SYNC'
                              : isResolvedManual
                                ? 'RESOLVED_MANUAL'
                                : a.status;
                            const tooltipParts = [
                              `${a.supplier} [${a.status}]`,
                              `key=${a.idempotencyKey}`,
                              a.supplierOrderId ? `ref=${a.supplierOrderId}` : '',
                              a.previousErrorCode ? `previousError=${a.previousErrorCode}` : '',
                              a.errorCode ? `code=${a.errorCode}` : '',
                              a.resolvedAt ? `resolved=${a.resolvedAt}` : '',
                              a.errorMessage ? `— ${a.errorMessage}` : '',
                            ].filter(Boolean);
                            return (
                              <div
                                key={`${a.idempotencyKey}-${idx}`}
                                className={`text-[10px] font-mono leading-snug truncate ${toneClass}`}
                                title={tooltipParts.join(' ')}
                              >
                                #{idx + 1} {a.supplier} · {displayStatus}
                                {a.supplierOrderId
                                  ? ` · ${a.supplierOrderId}`
                                  : a.errorCode
                                    ? ` · ${a.errorCode}`
                                    : ''}
                                {(isResolvedSync || isResolvedManual) && a.previousErrorCode && (
                                  <span className="text-[#8E929E]"> (was {a.previousErrorCode})</span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                      {attempts.length === 0 && o.failoverAttempts && o.failoverAttempts.length > 0 && (
                        <div className="mt-1 space-y-0.5 max-w-[250px]">
                          {o.failoverAttempts.map((a, idx) => (
                            <div
                              key={`${a.provider}-${idx}`}
                              className="text-[10px] font-mono text-[#FBBF24] truncate"
                              title={`${a.provider} (${a.sku}): ${a.error}`}
                            >
                              Legacy #{idx + 1} {a.provider}: {a.error}
                            </div>
                          ))}
                        </div>
                      )}
                      {o.adminNotes && (
                        <div
                          className={`text-[11px] mt-0.5 max-w-[230px] truncate ${
                            o.orderStatus === 'COMPLETED' ? 'text-[#8E929E]' : 'text-[#FBBF24]'
                          }`}
                          title={o.adminNotes}
                        >
                          {o.adminNotes}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-col gap-0.5 items-start">
                        <StatusTag label={routeBadgeLabel(o.routingTarget)} tone="neutral" />
                        {o.providerUsed && <StatusTag label={o.providerUsed} tone="accent" />}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#F4F4F5]">
                      <div>{formatPkr(o.unitPriceSnapshot)}</div>
                      {o.providerCostUsd !== null && (
                        <div className="text-[11px] text-[#8E929E]">Cost {formatUsd(o.providerCostUsd)}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-col gap-0.5 items-start">
                        <StatusTag label={formatLabel(o.paymentStatus)} tone={paymentStatusTone(o.paymentStatus)} />
                        {isVerifiedAutoCompleted ? (
                          <StatusTag
                            label={
                              o.completionSource === 'VERIFIED_VIA_SYNC'
                                ? 'Verified (Auto-Synced)'
                                : o.completionSource === 'AUTO_SYNC'
                                  ? 'Auto-Synced Completed'
                                  : 'Completed (API)'
                            }
                            tone="success"
                          />
                        ) : isManualCompleted ? (
                          <StatusTag label="Completed Manually" tone="accent" />
                        ) : isNeedsVerification ? (
                          <StatusTag
                            label={
                              o.dispatchErrorCode === 'TIMEOUT_NEEDS_VERIFY'
                                ? 'Needs Verification (Timeout)'
                                : 'Needs Verification (409 Conflict)'
                            }
                            tone="warning"
                          />
                        ) : (
                          <StatusTag label={formatLabel(o.orderStatus)} tone={orderStatusTone(o.orderStatus)} />
                        )}
                        {o.paymentMethodName && (
                          <div className="text-[11px] text-[#A1A5B0] mt-0.5">{o.paymentMethodName}</div>
                        )}
                        {o.screenshotUrl && (
                          <button
                            type="button"
                            onClick={() => setLightboxUrl(o.screenshotUrl!)}
                            className="text-[11px] text-[#60A5FA] hover:underline"
                          >
                            View receipt
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-[#8E929E] tabular-nums whitespace-nowrap">
                      {formatTimestamp(o.createdAt)}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <div className="inline-flex flex-wrap justify-end items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openChatDrawer(o)}
                          className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#22242A] text-[#F4F4F5] hover:bg-[#1A1C21] inline-flex items-center gap-1 whitespace-nowrap"
                        >
                          <MessageSquare className="w-3 h-3 text-[#60A5FA]" />
                          Chat & QR
                        </button>
                        {canDispatch && (
                          <button
                            type="button"
                            disabled={busyId === o.id}
                            onClick={() => dispatchToProvider(o, false)}
                            className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#2563EB]/40 text-[#60A5FA] hover:bg-[#2563EB]/10 inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            <Send className="w-3 h-3" />
                            Dispatch
                          </button>
                        )}
                        {canVerifyOrSync && (
                          <button
                            type="button"
                            disabled={busyId === o.id}
                            onClick={() => syncProviderStatus(o.id)}
                            className={`px-2 py-1 text-[11px] font-medium rounded-[4px] border whitespace-nowrap ${
                              isNeedsVerification && !o.providerOrderId
                                ? 'border-[#F59E0B]/40 text-[#FBBF24] hover:bg-[#F59E0B]/10'
                                : 'border-[#22242A] text-[#A1A5B0] hover:text-[#F4F4F5]'
                            }`}
                          >
                            {isNeedsVerification && !o.providerOrderId ? 'Verify' : 'Sync'}
                          </button>
                        )}
                        {canMutate && o.orderStatus !== 'MANUAL_PROCESSING' && (
                          <button
                            type="button"
                            disabled={busyId === o.id}
                            onClick={() => updateOrderStatus(o.id, 'MANUAL_PROCESSING')}
                            className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#F59E0B]/35 text-[#FBBF24] hover:bg-[#F59E0B]/10 whitespace-nowrap"
                          >
                            Manual
                          </button>
                        )}
                        {canMutate && o.paymentStatus === 'APPROVED' && (
                          <button
                            type="button"
                            disabled={busyId === o.id}
                            onClick={() => {
                              const rawNote = o.adminNotes || '';
                              const isSystemErrorNote = /^\[(HTTP_409|TIMEOUT_NEEDS_VERIFY|DISPATCH_|OUT_OF_STOCK|INSUFFICIENT_BALANCE|PRICE_LOCK)/.test(rawNote.trim());
                              setNoteModalOrder({
                                order: o,
                                targetStatus: 'COMPLETED',
                                notes: isSystemErrorNote ? '' : rawNote,
                                deliveryCodesText: (o.deliveryCodes || []).join('\n'),
                              });
                            }}
                            className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#22C55E]/35 text-[#4ADE80] hover:bg-[#22C55E]/10 whitespace-nowrap"
                          >
                            Complete
                          </button>
                        )}
                        {canMutate && (
                          <button
                            type="button"
                            disabled={busyId === o.id}
                            onClick={() =>
                              setNoteModalOrder({
                                order: o,
                                targetStatus: 'CANCELLED',
                                notes: o.adminNotes || '',
                                deliveryCodesText: '',
                              })
                            }
                            className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#EF4444]/35 text-[#F87171] hover:bg-[#EF4444]/10 whitespace-nowrap"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {chatOrder && (
        <div className="fixed inset-0 z-50 bg-black/70 flex justify-end">
          <div className="w-full max-w-[440px] h-full bg-[#131417] border-l border-[#22242A] flex flex-col">
            <div className="p-4 border-b border-[#22242A] flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[14px] font-semibold text-[#F4F4F5]">{chatOrder.orderCode}</h3>
                <p className="text-[12px] text-[#8E929E] mt-0.5">
                  {chatOrder.customerName} · {chatOrder.packageName} ({formatPkr(chatOrder.unitPriceSnapshot)})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setChatOrder(null)}
                className="text-[#8E929E] hover:text-[#F4F4F5]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {chatOrder.providerUsed === 'RAGNER' && chatOrder.providerOrderId && (
              <div className="px-4 py-2.5 border-b border-[#22242A] bg-[#0B0C0E] flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#A1A5B0]">Supplier Login QR</span>
                <button
                  type="button"
                  onClick={() => loadRagnerQr(chatOrder.id)}
                  className="h-7 px-2.5 text-[11px] text-[#60A5FA] border border-[#2563EB]/40 rounded-[4px] inline-flex items-center gap-1"
                >
                  <QrCode className="w-3 h-3" />
                  Load QR Preview
                </button>
              </div>
            )}

            {ragnerQrPreview && (
              <div className="p-3 border-b border-[#22242A] bg-[#0B0C0E] flex items-center gap-3">
                <img src={ragnerQrPreview} alt="Login QR" className="w-24 h-24 bg-white rounded-[4px] object-contain" />
                <div className="space-y-1.5">
                  <div className="text-[12px] text-[#F4F4F5]">Live QR ready</div>
                  <button
                    type="button"
                    onClick={() => setRagnerQrPreview(null)}
                    className="text-[11px] text-[#8E929E] hover:text-[#F4F4F5]"
                  >
                    Hide preview
                  </button>
                </div>
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {loadingChat ? (
                <div className="text-[12px] text-[#8E929E] text-center py-8">Loading messages...</div>
              ) : messages.length === 0 ? (
                <div className="text-[12px] text-[#8E929E] text-center py-8">
                  No messages yet. Send payment instructions, a custom amount, or a QR image to the customer.
                </div>
              ) : (
                messages.map((m) => (
                  <div
                    key={m.id}
                    className={`p-3 rounded-[6px] border text-[13px] space-y-2 ${
                      m.senderRole === 'ADMIN'
                        ? 'bg-[#2563EB]/10 border-[#2563EB]/30 ml-6'
                        : m.senderRole === 'SYSTEM'
                          ? 'bg-[#F59E0B]/10 border-[#F59E0B]/30'
                          : 'bg-[#0B0C0E] border-[#22242A] mr-6'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] text-[#8E929E]">
                      <span className="font-medium text-[#D4D6DC]">
                        {m.senderRole === 'ADMIN' ? 'You' : m.senderRole === 'SYSTEM' ? 'System' : 'Customer'}
                      </span>
                      <span className="font-mono">{formatTimestamp(m.createdAt)}</span>
                    </div>
                    <p className="text-[#F4F4F5] whitespace-pre-wrap break-words">{m.message}</p>
                    {m.requestedAmount !== null && m.requestedAmount > 0 && (
                      <div className="text-[12px] font-mono tabular-nums text-[#FBBF24]">
                        Requested amount: {formatPkr(m.requestedAmount)}
                      </div>
                    )}
                    {m.qrImageUrl && (
                      <img
                        src={m.qrImageUrl}
                        alt="Attached QR"
                        className="max-w-[200px] max-h-[200px] object-contain bg-white rounded-[4px] border border-[#22242A]"
                      />
                    )}
                  </div>
                ))
              )}
              <div ref={chatEndRef} />
            </div>

            <form onSubmit={handleSendMessage} className="p-4 border-t border-[#22242A] bg-[#0F1013] space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  step="1"
                  min="1"
                  value={reqAmountPkr}
                  onChange={(e) => setReqAmountPkr(e.target.value)}
                  placeholder="Request PKR (optional)"
                  className="h-8 px-2.5 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
                <button
                  type="button"
                  onClick={attachPaymentDetails}
                  className="h-8 px-2.5 text-[11px] font-medium text-[#D4D6DC] bg-[#0B0C0E] hover:bg-[#1A1C21] border border-[#22242A] rounded-[4px] flex items-center justify-center gap-1"
                >
                  <CreditCard className="w-3.5 h-3.5 text-[#60A5FA]" />
                  Attach Payment Details
                </button>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={qrUrl}
                  onChange={(e) => setQrUrl(e.target.value)}
                  placeholder="QR image URL (optional)"
                  className="flex-1 h-8 px-2.5 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
                <label className="h-8 px-2.5 text-[11px] text-[#D4D6DC] bg-[#0B0C0E] hover:bg-[#1A1C21] border border-[#22242A] rounded-[4px] cursor-pointer inline-flex items-center gap-1 shrink-0">
                  <ImagePlus className="w-3.5 h-3.5" />
                  QR
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    onChange={handleQrUpload}
                    className="hidden"
                  />
                </label>
              </div>

              {qrUrl && (
                <div className="flex items-center justify-between gap-2 p-2 bg-[#0B0C0E] border border-[#22242A] rounded-[4px]">
                  <img src={qrUrl} alt="QR draft" className="w-12 h-12 object-contain bg-white rounded-[3px]" />
                  <button
                    type="button"
                    onClick={() => setQrUrl('')}
                    className="text-[11px] text-[#F87171]"
                  >
                    Remove
                  </button>
                </div>
              )}

              <textarea
                rows={2}
                required
                value={chatText}
                onChange={(e) => setChatText(e.target.value)}
                placeholder="Write a message to the customer..."
                className="w-full p-2.5 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
              />

              <button
                type="submit"
                disabled={sendingMsg || !chatText.trim()}
                className="w-full h-9 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] disabled:opacity-50"
              >
                {sendingMsg ? 'Sending...' : 'Send Message'}
              </button>
            </form>
          </div>
        </div>
      )}

      {overrideConfirm && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-[420px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5">
            <h3 className="text-[14px] font-semibold text-[#FBBF24] mb-1">Profit Lock Triggered</h3>
            <p className="text-[12px] font-mono text-[#8E929E] mb-3">{overrideConfirm.orderCode}</p>
            <p className="text-[13px] text-[#F4F4F5] mb-4">{overrideConfirm.reason}</p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOverrideConfirm(null)}
                className="h-8 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
              >
                Keep Manual
              </button>
              <button
                type="button"
                disabled={busyId === overrideConfirm.orderId}
                onClick={() => {
                  const target = orders.find((x) => x.id === overrideConfirm.orderId);
                  if (target) dispatchToProvider(target, true);
                }}
                className="h-8 px-3 text-[12px] font-medium bg-[#D97706] hover:bg-[#B45309] text-white rounded-[4px]"
              >
                Override & Dispatch
              </button>
            </div>
          </div>
        </div>
      )}

      {noteModalOrder && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-[420px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5">
            <h3 className="text-[14px] font-semibold text-[#F4F4F5] mb-1">
              {noteModalOrder.targetStatus === 'COMPLETED' ? 'Complete Order' : 'Cancel Order'}
            </h3>
            <p className="text-[12px] text-[#8E929E] mb-4 font-mono">
              {noteModalOrder.order.orderCode} · {noteModalOrder.order.packageName}
            </p>
            {noteModalOrder.targetStatus === 'COMPLETED' && (
              <div className="mb-3">
                <label className="block text-[12px] text-[#A1A5B0] mb-1.5">
                  Redeem / Voucher Code{noteModalOrder.order.playerId === 'REDEEM_CODE' ? ' (Shown to Customer)' : ' (Optional)'}
                </label>
                <textarea
                  rows={3}
                  value={noteModalOrder.deliveryCodesText}
                  onChange={(e) =>
                    setNoteModalOrder({ ...noteModalOrder, deliveryCodesText: e.target.value })
                  }
                  placeholder="Paste redeem code(s), one per line..."
                  className="w-full p-2.5 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#4ADE80] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
                />
                <p className="text-[11px] text-[#8E929E] mt-1">
                  Codes saved here are encrypted and shown to the customer with a Copy button.
                </p>
              </div>
            )}
            <label className="block text-[12px] text-[#A1A5B0] mb-1.5">Note (Optional)</label>
            <textarea
              rows={2}
              value={noteModalOrder.notes}
              onChange={(e) => setNoteModalOrder({ ...noteModalOrder, notes: e.target.value })}
              placeholder="Delivery reference or cancellation reason..."
              className="w-full p-2.5 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNoteModalOrder(null)}
                className="h-8 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
              >
                Back
              </button>
              <button
                type="button"
                disabled={busyId === noteModalOrder.order.id}
                onClick={() => {
                  const codes =
                    noteModalOrder.targetStatus === 'COMPLETED'
                      ? noteModalOrder.deliveryCodesText
                          .split('\n')
                          .map((line) => line.trim())
                          .filter(Boolean)
                      : undefined;
                  updateOrderStatus(
                    noteModalOrder.order.id,
                    noteModalOrder.targetStatus,
                    noteModalOrder.notes.trim() || undefined,
                    codes && codes.length > 0 ? codes : undefined
                  );
                }}
                className={`h-8 px-3 text-[12px] font-medium text-white rounded-[4px] ${
                  noteModalOrder.targetStatus === 'COMPLETED'
                    ? 'bg-[#16A34A] hover:bg-[#15803D]'
                    : 'bg-[#DC2626] hover:bg-[#B91C1C]'
                }`}
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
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
