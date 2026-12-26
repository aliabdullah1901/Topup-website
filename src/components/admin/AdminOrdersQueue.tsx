import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  CreditCard,
  Download,
  ImagePlus,
  Link2,
  Loader2,
  MessageSquare,
  QrCode,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  X,
} from 'lucide-react';
import { apiFetch, ApiError, apiUrl, formatPkr, formatTimestamp, formatUsd, getAuthHeaders } from '../../lib/api';
import { filterValidRedeemCodes } from '../../lib/deliveryCodes';
import {
  getOrderQueueBucket,
  isSafeSupplierRef,
  isSystemDiagnosticNote,
  parseOrderDiagnostics,
  resolveNormalizedOrderStatus,
  type QueueFilterBucket,
} from '../../lib/orderDiagnostics';
import type {
  AdminOrder,
  OrderMessage,
  OrderStatus,
  PaymentMethodRecord,
  RoutingMode,
} from '../../types/portal';
import type { ReceiptOrderPayload } from '../../types/receipt';
import { formatLabel, StatusTag } from '../StatusTag';
import { CustomerReceiptModal } from '../CustomerReceiptModal';

export interface FocusBatchInfo {
  batchId: string;
  orderIds: string[];
  startedAt: number;
}

interface AdminOrdersQueueProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
  onSyncPendingCount: () => void;
  focusBatch?: FocusBatchInfo | null;
  onClearFocusBatch?: () => void;
}

function isTerminalOrderStatus(status: OrderStatus): boolean {
  return (
    status === 'COMPLETED' ||
    status === 'MANUAL_PROCESSING' ||
    status === 'HELD_REVIEW' ||
    status === 'CANCELLED'
  );
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    el.style.left = '-9999px';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    el.remove();
    return ok;
  } catch {
    return false;
  }
}

type RouteFilter =
  | 'MANUAL_DASHBOARD'
  | 'ALL'
  | 'DIRECT'
  | 'AUTO_BEST_PRICE'
  | 'AUTO_PROVIDER'
  | 'FALLBACK_CHAIN';

const ROUTE_TABS: Array<{ key: RouteFilter; label: string }> = [
  { key: 'MANUAL_DASHBOARD', label: 'Manual Queue' },
  { key: 'ALL', label: 'All Orders' },
  { key: 'DIRECT', label: 'Direct Orders' },
  { key: 'AUTO_BEST_PRICE', label: 'Auto Best' },
  { key: 'AUTO_PROVIDER', label: 'Auto Fixed' },
  { key: 'FALLBACK_CHAIN', label: 'Fallback' },
];

export function AdminOrdersQueue({
  onNotify,
  onSyncPendingCount,
  focusBatch = null,
  onClearFocusBatch,
}: AdminOrdersQueueProps) {
  const [routeFilter, setRouteFilter] = useState<RouteFilter>(() =>
    focusBatch ? 'DIRECT' : 'MANUAL_DASHBOARD'
  );
  const [quickFilter, setQuickFilter] = useState<QueueFilterBucket>(() =>
    focusBatch ? 'ALL' : 'ACTION_NEEDED'
  );
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const inFlightIdsRef = useRef<Set<string>>(new Set());
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [includePackName, setIncludePackName] = useState(false);
  const [copiedRowId, setCopiedRowId] = useState<string | null>(null);
  const [copiedRefId, setCopiedRefId] = useState<string | null>(null);
  const [copiedBulk, setCopiedBulk] = useState(false);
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
  const [timeoutResolveModal, setTimeoutResolveModal] = useState<{
    order: AdminOrder;
    mode: 'ATTACH_AND_COMPLETE' | 'CONFIRM_NOT_PLACED';
    providerOrderId: string;
    notes: string;
    deliveryCodesText: string;
    allowRetry: boolean;
    logApiSpend: boolean;
    spendAmountUsd: string;
    spendKind: 'DIFF_ALLOCATION' | 'DISPATCH';
    spendCategory: 'RETRY_OR_CONFLICT' | 'MANUAL_ORDER' | 'FEE_OR_SLIPPAGE' | 'EXTERNAL_TRANSFER' | 'OTHER';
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
  const [receiptModalOpen, setReceiptModalOpen] = useState(false);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptOrderCode, setReceiptOrderCode] = useState('');
  const [receiptPayload, setReceiptPayload] = useState<ReceiptOrderPayload | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const lastFocusBatchKeyRef = useRef<string | null>(null);

  const handleOpenReceipt = useCallback(async (ord: AdminOrder) => {
    if (ord.isBulkOrder || ord.playerId === 'REDEEM_CODE') return;
    setReceiptModalOpen(true);
    setReceiptLoading(true);
    setReceiptOrderCode(ord.orderCode);
    setReceiptPayload(null);
    setReceiptError(null);
    try {
      const res = await apiFetch<{
        available: boolean;
        receipt?: ReceiptOrderPayload;
        message?: string;
      }>(`/api/v1/admin/orders/${ord.id}/receipt`, { method: 'POST' });
      if (res.available && res.receipt) {
        setReceiptPayload(res.receipt);
      } else {
        setReceiptError(res.message || 'Receipt not available.');
      }
    } catch (err) {
      setReceiptError(err instanceof ApiError ? err.message : 'Receipt not available.');
    } finally {
      setReceiptLoading(false);
    }
  }, []);

  const loadOrders = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const params = new URLSearchParams();
        if (routeFilter !== 'ALL' && routeFilter !== 'DIRECT') {
          params.set('routing_target', routeFilter);
        }
        if (
          statusFilter !== 'ALL' &&
          statusFilter !== 'NEEDS_VERIFICATION' &&
          statusFilter !== 'VERIFIED_COMPLETED' &&
          statusFilter !== 'MANUAL_COMPLETED'
        ) {
          params.set('order_status', statusFilter);
        } else if (statusFilter === 'NEEDS_VERIFICATION') {
          params.set('order_status', 'MANUAL_PROCESSING');
        } else if (statusFilter === 'VERIFIED_COMPLETED' || statusFilter === 'MANUAL_COMPLETED') {
          params.set('order_status', 'COMPLETED');
        }

        const res = await apiFetch<{ orders: AdminOrder[] }>(`/api/v1/admin/orders?${params.toString()}`);
        setOrders(res.orders);
      } catch (err) {
        if (!quiet) {
          onNotify('error', err instanceof ApiError ? err.message : 'Failed to load orders.');
        }
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [routeFilter, statusFilter, onNotify]
  );

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  // Switch cleanly to Direct Orders when a newly placed direct batch arrives
  useEffect(() => {
    if (!focusBatch) {
      lastFocusBatchKeyRef.current = null;
      return;
    }
    const key = `${focusBatch.batchId}:${focusBatch.startedAt}`;
    if (lastFocusBatchKeyRef.current === key) return;
    lastFocusBatchKeyRef.current = key;
    setRouteFilter('DIRECT');
    setQuickFilter('ALL');
    setStatusFilter('ALL');
    setSearchQuery('');
  }, [focusBatch]);

  const focusBatchIdSet = useMemo(
    () => new Set(focusBatch?.orderIds || []),
    [focusBatch]
  );

  const focusBatchStats = useMemo(() => {
    if (!focusBatch || focusBatch.orderIds.length === 0) return null;
    const matched = orders.filter((o) => focusBatchIdSet.has(o.id));
    let completed = 0;
    let manual = 0;
    let held = 0;
    let cancelled = 0;
    let active = 0;
    for (const o of matched) {
      if (o.orderStatus === 'COMPLETED') completed += 1;
      else if (o.orderStatus === 'MANUAL_PROCESSING') manual += 1;
      else if (o.orderStatus === 'HELD_REVIEW') held += 1;
      else if (o.orderStatus === 'CANCELLED') cancelled += 1;
      else active += 1;
    }
    const missing = Math.max(0, focusBatch.orderIds.length - matched.length);
    const total = focusBatch.orderIds.length;
    const isActive = active > 0 || missing > 0;
    return { total, completed, manual, held, cancelled, active: active + missing, isActive };
  }, [focusBatch, focusBatchIdSet, orders]);

  // Quietly poll every 2.5s while any focused batch order is still pending/in-flight/queued (max 90s)
  useEffect(() => {
    if (!focusBatch || focusBatch.orderIds.length === 0) return;
    const elapsed = Date.now() - focusBatch.startedAt;
    if (elapsed >= 90_000) return;

    let cancelled = false;
    let polling = false;
    const tick = async () => {
      if (cancelled || polling || document.hidden) return;
      if (Date.now() - focusBatch.startedAt >= 90_000) {
        window.clearInterval(timer);
        return;
      }
      polling = true;
      try {
        const res = await apiFetch<{ orders: AdminOrder[] }>('/api/v1/admin/orders');
        if (cancelled) return;
        const fresh = res.orders || [];
        if (routeFilter === 'DIRECT' || routeFilter === 'ALL') {
          setOrders(fresh);
        } else {
          void loadOrders(true);
        }
        const matched = fresh.filter((o) => focusBatchIdSet.has(o.id));
        const allTerminal =
          matched.length >= focusBatch.orderIds.length &&
          matched.every((o) => isTerminalOrderStatus(o.orderStatus));
        if (allTerminal) {
          window.clearInterval(timer);
          onSyncPendingCount();
        }
      } catch {
        // Silent retry on next tick
      } finally {
        polling = false;
      }
    };

    const timer = window.setInterval(tick, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [focusBatch, focusBatchIdSet, loadOrders, onSyncPendingCount, routeFilter]);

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
    if (inFlightIdsRef.current.has(orderId)) return;
    inFlightIdsRef.current.add(orderId);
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
      inFlightIdsRef.current.delete(orderId);
      setBusyId(null);
    }
  }

  async function dispatchToProvider(order: AdminOrder, forceOverride = false) {
    if (inFlightIdsRef.current.has(order.id)) return;
    inFlightIdsRef.current.add(order.id);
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
      inFlightIdsRef.current.delete(order.id);
      setBusyId(null);
    }
  }

  async function syncProviderStatus(orderId: string) {
    if (inFlightIdsRef.current.has(orderId)) return;
    inFlightIdsRef.current.add(orderId);
    setBusyId(orderId);
    try {
      const res = await apiFetch<{ message: string }>(`/api/v1/admin/orders/${orderId}/sync`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      onNotify('success', res.message);
      await loadOrders();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'MISSING_PROVIDER_ORDER_ID') {
        onNotify('error', err.message);
      } else {
        onNotify('error', err instanceof ApiError ? err.message : 'Sync failed.');
      }
    } finally {
      inFlightIdsRef.current.delete(orderId);
      setBusyId(null);
    }
  }

  async function submitTimeoutResolution() {
    if (!timeoutResolveModal) return;
    const { order, mode } = timeoutResolveModal;
    if (inFlightIdsRef.current.has(order.id)) return;
    inFlightIdsRef.current.add(order.id);
    setBusyId(order.id);
    try {
      if (mode === 'ATTACH_AND_COMPLETE') {
        const codes = timeoutResolveModal.deliveryCodesText
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean);
        const amountNum = Number(timeoutResolveModal.spendAmountUsd);
        const logSpend =
          timeoutResolveModal.logApiSpend && Number.isFinite(amountNum) && amountNum > 0;
        if (timeoutResolveModal.logApiSpend && (!Number.isFinite(amountNum) || amountNum <= 0)) {
          onNotify('error', 'Enter a valid positive USD/USDT amount or uncheck Log API Spend.');
          return;
        }
        const res = await apiFetch<{ message: string }>(
          `/api/v1/admin/orders/${order.id}/resolve-timeout`,
          {
            method: 'POST',
            body: JSON.stringify({
              action: 'ATTACH_AND_COMPLETE',
              providerOrderId: timeoutResolveModal.providerOrderId.trim() || undefined,
              notes: timeoutResolveModal.notes.trim() || undefined,
              deliveryCodes: codes.length > 0 ? codes : undefined,
              logApiSpend: logSpend,
              spendAmountUsd: logSpend ? amountNum : undefined,
              spendKind: logSpend ? timeoutResolveModal.spendKind : undefined,
              spendCategory: logSpend ? timeoutResolveModal.spendCategory : undefined,
            }),
          }
        );
        setTimeoutResolveModal(null);
        onNotify('success', res.message);
      } else {
        const cleanNote = timeoutResolveModal.notes.trim();
        if (cleanNote.length < 2) {
          onNotify('error', 'Enter a short note confirming this order was not placed in TH Gamers.');
          return;
        }
        const res = await apiFetch<{ message: string }>(
          `/api/v1/admin/orders/${order.id}/resolve-timeout`,
          {
            method: 'POST',
            body: JSON.stringify({
              action: 'CONFIRM_NOT_PLACED',
              notes: cleanNote,
              allowRetry: timeoutResolveModal.allowRetry,
            }),
          }
        );
        setTimeoutResolveModal(null);
        onNotify('success', res.message);
      }
      await loadOrders();
      onSyncPendingCount();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to resolve timeout order.');
    } finally {
      inFlightIdsRef.current.delete(order.id);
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

  const baseScopedOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orders.filter((o) => {
      if (routeFilter === 'DIRECT') {
        const isDirect = o.orderSource === 'ADMIN_DIRECT' || o.customerId === 'ADMIN_DIRECT';
        if (!isDirect) return false;
      }
      if (statusFilter === 'NEEDS_VERIFICATION') {
        const isVerify =
          (o.orderStatus === 'MANUAL_PROCESSING' || o.orderStatus === 'HELD_REVIEW') &&
          (o.dispatchErrorCode === 'TIMEOUT_NEEDS_VERIFY' ||
            String(o.dispatchErrorCode || '').startsWith('HTTP_409') ||
            o.manualResolutionStatus === 'NEEDS_VERIFICATION' ||
            o.orderStatus === 'HELD_REVIEW');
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
  }, [orders, routeFilter, searchQuery, statusFilter]);

  const queueCounts = useMemo(() => {
    let actionNeeded = 0;
    let resolved = 0;
    let cancelled = 0;
    for (const o of baseScopedOrders) {
      const bucket = getOrderQueueBucket(o);
      if (bucket === 'ACTION_NEEDED') actionNeeded += 1;
      else if (bucket === 'RESOLVED') resolved += 1;
      else cancelled += 1;
    }
    return {
      actionNeeded,
      resolved,
      cancelled,
      all: baseScopedOrders.length,
    };
  }, [baseScopedOrders]);

  const filteredOrders = useMemo(() => {
    if (quickFilter === 'ALL') return baseScopedOrders;
    return baseScopedOrders.filter((o) => getOrderQueueBucket(o) === quickFilter);
  }, [baseScopedOrders, quickFilter]);

  const visibleIds = useMemo(() => filteredOrders.map((o) => o.id), [filteredOrders]);
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
  const someVisibleSelected =
    !allVisibleSelected && visibleIds.some((id) => selectedIds.has(id));

  const selectedOrders = useMemo(
    () => orders.filter((o) => selectedIds.has(o.id)),
    [orders, selectedIds]
  );

  const selectedRedeemCount = useMemo(
    () =>
      selectedOrders.reduce(
        (sum, o) => sum + filterValidRedeemCodes(o.deliveryCodes).length,
        0
      ),
    [selectedOrders]
  );

  function toggleSelectAllVisible() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const id of visibleIds) next.delete(id);
      } else {
        for (const id of visibleIds) next.add(id);
      }
      return next;
    });
  }

  function toggleSelectRow(orderId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  }

  function toggleExpandRow(orderId: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  }

  async function handleCopyRowCodes(order: AdminOrder) {
    const codes = filterValidRedeemCodes(order.deliveryCodes);
    if (codes.length === 0) return;
    const text = codes.join('\n');
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedRowId(order.id);
      window.setTimeout(() => {
        setCopiedRowId((curr) => (curr === order.id ? null : curr));
      }, 1800);
    } else {
      onNotify('error', 'Unable to copy codes to clipboard.');
    }
  }

  async function handleCopySupplierRef(order: AdminOrder) {
    if (!isSafeSupplierRef(order.providerOrderId)) return;
    const ok = await copyTextToClipboard(order.providerOrderId.trim());
    if (ok) {
      setCopiedRefId(order.id);
      window.setTimeout(() => {
        setCopiedRefId((curr) => (curr === order.id ? null : curr));
      }, 1800);
    } else {
      onNotify('error', 'Unable to copy supplier reference ID.');
    }
  }

  async function handleCopySelectedCodes() {
    const lines: string[] = [];
    for (const o of selectedOrders) {
      const codes = filterValidRedeemCodes(o.deliveryCodes);
      for (const code of codes) {
        lines.push(includePackName ? `${o.packageName} | ${code}` : code);
      }
    }
    if (lines.length === 0) {
      onNotify('error', 'Selected orders do not have any redeem codes yet.');
      return;
    }
    const ok = await copyTextToClipboard(lines.join('\n'));
    if (ok) {
      setCopiedBulk(true);
      onNotify('success', `Copied ${lines.length} redeem code${lines.length === 1 ? '' : 's'}.`);
      window.setTimeout(() => setCopiedBulk(false), 1800);
    } else {
      onNotify('error', 'Unable to copy selected codes.');
    }
  }

  const selectAllRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  return (
    <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
      <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-5">
          {ROUTE_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => {
                setRouteFilter(t.key);
                if (t.key === 'MANUAL_DASHBOARD') {
                  setQuickFilter('ACTION_NEEDED');
                }
              }}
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
            onChange={(e) => {
              const next = e.target.value;
              setStatusFilter(next);
              if (next === 'COMPLETED' || next === 'VERIFIED_COMPLETED' || next === 'MANUAL_COMPLETED') {
                setQuickFilter('RESOLVED');
              } else if (next === 'CANCELLED') {
                setQuickFilter('CANCELLED');
              } else if (next !== 'ALL') {
                setQuickFilter('ALL');
              }
            }}
            aria-label="Filter by exact status"
            className="h-8 px-2.5 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
          >
            <option value="ALL">All Statuses</option>
            <option value="PENDING_PAYMENT">Pending Payment</option>
            <option value="QUEUED">Queued</option>
            <option value="MANUAL_PROCESSING">Manual Processing</option>
            <option value="HELD_REVIEW">Held — Manual Check</option>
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

      {/* Quick Filter Chips */}
      <div
        className="px-4 py-2.5 border-b border-[#22242A] bg-[#0F1013] flex flex-wrap items-center gap-2"
        role="tablist"
        aria-label="Queue filter"
      >
        {(
          [
            { key: 'ACTION_NEEDED', label: 'Action Needed', count: queueCounts.actionNeeded, accent: 'amber' },
            { key: 'RESOLVED', label: 'Resolved', count: queueCounts.resolved, accent: 'green' },
            { key: 'CANCELLED', label: 'Cancelled', count: queueCounts.cancelled, accent: 'red' },
            { key: 'ALL', label: 'All', count: queueCounts.all, accent: 'blue' },
          ] as const
        ).map((chip) => {
          const active = quickFilter === chip.key;
          const activeClass =
            chip.accent === 'amber'
              ? 'bg-[#F59E0B]/15 border-[#F59E0B]/45 text-[#FCD34D]'
              : chip.accent === 'green'
                ? 'bg-[#22C55E]/15 border-[#22C55E]/45 text-[#86EFAC]'
                : chip.accent === 'red'
                  ? 'bg-[#EF4444]/15 border-[#EF4444]/45 text-[#FCA5A5]'
                  : 'bg-[#2563EB]/20 border-[#2563EB]/50 text-[#93C5FD]';
          return (
            <button
              key={chip.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setQuickFilter(chip.key)}
              className={`h-7 px-2.5 text-[12px] font-medium rounded-[4px] border inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                active
                  ? activeClass
                  : 'bg-[#131417] border-[#22242A] text-[#A1A5B0] hover:text-[#F4F4F5] hover:border-[#30333B]'
              }`}
            >
              <span>{chip.label}</span>
              <span className="font-mono text-[11px] tabular-nums opacity-85">{chip.count}</span>
            </button>
          );
        })}
      </div>

      {focusBatch && focusBatchStats && (
        <div className="px-4 py-2.5 border-b border-[#2563EB]/30 bg-[#2563EB]/10 flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-2 text-[#DBEAFE]">
            {focusBatchStats.isActive && (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#60A5FA] shrink-0" />
            )}
            <span className="font-medium">
              Live Direct Batch{' '}
              <span className="font-mono text-[#93C5FD]">
                ({focusBatch.batchId.slice(-8)})
              </span>
            </span>
            <span className="text-[#93C5FD] font-mono tabular-nums">
              {focusBatchStats.completed} completed · {focusBatchStats.active} in flight/queued ·{' '}
              {focusBatchStats.manual} manual
              {focusBatchStats.held > 0 ? ` · ${focusBatchStats.held} held` : ''}
              {focusBatchStats.cancelled > 0 ? ` · ${focusBatchStats.cancelled} cancelled` : ''}
            </span>
          </div>
          {onClearFocusBatch && (
            <button
              type="button"
              onClick={onClearFocusBatch}
              className="text-[11px] text-[#93C5FD] hover:text-white px-2 py-0.5 border border-[#2563EB]/40 rounded-[4px]"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {selectedIds.size > 0 && (
        <div className="px-4 py-2.5 border-b border-[#22242A] bg-[#0F1013] flex flex-wrap items-center justify-between gap-3 text-[12px]">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-medium text-[#F4F4F5] tabular-nums">
              {selectedIds.size} selected
              <span className="text-[#8E929E] font-normal ml-1.5">
                ({selectedRedeemCount} redeem code{selectedRedeemCount === 1 ? '' : 's'})
              </span>
            </span>
            <label className="inline-flex items-center gap-1.5 text-[#A1A5B0] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includePackName}
                onChange={(e) => setIncludePackName(e.target.checked)}
                className="w-3.5 h-3.5 accent-[#2563EB] rounded-[2px]"
              />
              Include Pack Name
            </label>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={selectedRedeemCount === 0}
              onClick={() => void handleCopySelectedCodes()}
              className="h-7 px-2.5 text-[11px] font-medium rounded-[4px] bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-40 text-white inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              {copiedBulk ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedBulk ? 'Copied!' : `Copy Selected Codes (${selectedRedeemCount})`}
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="h-7 px-2.5 text-[11px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[4px]"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[#22242A] text-[11px] font-medium text-[#8E929E]">
              <th className="py-2.5 pl-4 pr-1 w-9">
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={toggleSelectAllVisible}
                  aria-label="Select all visible orders"
                  className="w-3.5 h-3.5 accent-[#2563EB] rounded-[2px] cursor-pointer"
                />
              </th>
              <th className="py-2.5 px-3">Order</th>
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
                <td colSpan={9} className="py-10 text-center text-[#8E929E]">
                  Loading orders...
                </td>
              </tr>
            ) : filteredOrders.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 text-center text-[#8E929E]">
                  {orders.length === 0 ? (
                    'No orders in this queue.'
                  ) : quickFilter === 'ACTION_NEEDED' && queueCounts.all > 0 ? (
                    <div className="space-y-2">
                      <div>No orders need action right now.</div>
                      <button
                        type="button"
                        onClick={() => setQuickFilter('ALL')}
                        className="text-[12px] text-[#60A5FA] hover:underline"
                      >
                        View all ({queueCounts.all})
                      </button>
                    </div>
                  ) : (
                    'No orders match your filter.'
                  )}
                </td>
              </tr>
            ) : (
              filteredOrders.map((o) => {
                const canMutate = o.orderStatus !== 'COMPLETED' && o.orderStatus !== 'CANCELLED';
                const dispatchState = o.dispatchState || 'PENDING';
                const validRedeemCodes = filterValidRedeemCodes(o.deliveryCodes);
                const isHeldReview = o.orderStatus === 'HELD_REVIEW';
                const isFocusedRow = focusBatchIdSet.has(o.id);
                const isSelected = selectedIds.has(o.id);
                const isExpanded = expandedIds.has(o.id);
                const isBusy = busyId === o.id;
                const diagnostics = parseOrderDiagnostics(o);
                const hasSafeRef = isSafeSupplierRef(o.providerOrderId);
                const isNeedsVerification =
                  (o.orderStatus === 'MANUAL_PROCESSING' || isHeldReview) &&
                  (o.dispatchErrorCode === 'TIMEOUT_NEEDS_VERIFY' ||
                    String(o.dispatchErrorCode || '').startsWith('HTTP_409') ||
                    o.manualResolutionStatus === 'NEEDS_VERIFICATION');
                const canDispatch =
                  canMutate &&
                  o.paymentStatus === 'APPROVED' &&
                  o.routingTarget !== 'MANUAL_DASHBOARD' &&
                  !o.providerOrderId &&
                  dispatchState === 'PENDING';
                const canVerifyOrSync =
                  canMutate && (Boolean(o.providerOrderId) || isNeedsVerification);
                const attempts = Array.isArray(o.supplierAttempts) ? o.supplierAttempts : [];
                const lastAttemptSupplier =
                  attempts.length > 0
                    ? String(attempts[attempts.length - 1]?.supplier || '').toUpperCase()
                    : '';
                const isThGamersOrder =
                  o.dispatchedSupplier === 'TH_GAMER' ||
                  o.providerUsed === 'TH_GAMER' ||
                  lastAttemptSupplier === 'TH_GAMER' ||
                  o.routingTarget === 'TH_GAMER_QUEUE';
                const isThTimeoutMissingId =
                  isThGamersOrder &&
                  o.orderStatus === 'MANUAL_PROCESSING' &&
                  dispatchState === 'PENDING_MANUAL_PROCESSING' &&
                  o.dispatchErrorCode === 'TIMEOUT_NEEDS_VERIFY' &&
                  !o.providerOrderId;
                const statusPill = resolveNormalizedOrderStatus(o, {
                  isNeedsVerification,
                  isThTimeoutMissingId,
                });
                const pillClass =
                  statusPill.tone === 'success'
                    ? 'border-[#22C55E]/35 bg-[#22C55E]/10 text-[#4ADE80]'
                    : statusPill.tone === 'warning'
                      ? 'border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#FBBF24]'
                      : statusPill.tone === 'danger'
                        ? 'border-[#EF4444]/35 bg-[#EF4444]/10 text-[#F87171]'
                        : statusPill.tone === 'accent'
                          ? 'border-[#3B82F6]/35 bg-[#3B82F6]/10 text-[#60A5FA]'
                          : 'border-[#30333B] bg-[#1A1C21] text-[#A1A5B0]';
                const diagBadgeClass =
                  diagnostics.spec?.tone === 'danger'
                    ? 'border-[#EF4444]/35 bg-[#EF4444]/10 text-[#FCA5A5]'
                    : diagnostics.spec?.tone === 'warning'
                      ? 'border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#FCD34D]'
                      : 'border-[#30333B] bg-[#1A1C21] text-[#A1A5B0]';

                return (
                  <Fragment key={o.id}>
                    <tr
                      className={`hover:bg-[#1A1C21] ${
                        isFocusedRow ? 'bg-[#2563EB]/[0.07]' : isSelected ? 'bg-[#2563EB]/[0.04]' : ''
                      }`}
                    >
                      <td className="py-2.5 pl-4 pr-1 align-top pt-3">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectRow(o.id)}
                          aria-label={`Select order ${o.orderCode}`}
                          className="w-3.5 h-3.5 accent-[#2563EB] rounded-[2px] cursor-pointer"
                        />
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <div className="font-mono text-[12px] text-[#F4F4F5]">{o.orderCode}</div>
                        {hasSafeRef && (
                          <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono text-[11px] text-[#60A5FA]">
                              Ref: {o.providerOrderId}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCopySupplierRef(o)}
                              className="px-1.5 py-0.5 text-[10px] font-medium rounded-[3px] border border-[#3B82F6]/30 bg-[#3B82F6]/10 hover:bg-[#3B82F6]/20 text-[#93C5FD] inline-flex items-center gap-1 whitespace-nowrap"
                              aria-label={`Copy supplier reference ${o.providerOrderId}`}
                            >
                              {copiedRefId === o.id ? (
                                <>
                                  <Check className="w-2.5 h-2.5" />
                                  Copied
                                </>
                              ) : (
                                <>
                                  <Copy className="w-2.5 h-2.5" />
                                  Copy Ref
                                </>
                              )}
                            </button>
                          </div>
                        )}
                        {dispatchState === 'IN_FLIGHT' && (
                          <div className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[3px] border border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[10px] font-medium text-[#FCD34D]">
                            <Loader2 className="w-2.5 h-2.5 animate-spin" />
                            <span>In Flight</span>
                          </div>
                        )}
                        {diagnostics.spec && (
                          <div className="mt-1.5 space-y-0.5 max-w-[240px]">
                            <span
                              className={`inline-flex items-center px-1.5 py-0.5 rounded-[3px] border text-[10px] font-medium ${diagBadgeClass}`}
                            >
                              {diagnostics.spec.label}
                            </span>
                            <div className="text-[11px] text-[#D4D6DC] leading-snug">
                              {diagnostics.spec.summary}
                            </div>
                          </div>
                        )}
                        {diagnostics.hasDetails && (
                          <button
                            type="button"
                            onClick={() => toggleExpandRow(o.id)}
                            aria-expanded={isExpanded}
                            className="mt-1 inline-flex items-center gap-1 text-[10.5px] font-medium text-[#8E929E] hover:text-[#F4F4F5] focus:outline-none focus:underline"
                          >
                            {isExpanded ? (
                              <ChevronUp className="w-3 h-3" />
                            ) : (
                              <ChevronDown className="w-3 h-3" />
                            )}
                            <span>{isExpanded ? 'Hide Details' : 'Details'}</span>
                          </button>
                        )}
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <div className="font-medium text-[#F4F4F5]">{o.customerName}</div>
                        <div className="text-[11px] text-[#8E929E]">
                          {o.customerType === 'REGULAR' ? 'Regular' : 'Prepaid'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <div className="text-[#F4F4F5]">{o.packageName}</div>
                        {o.playerId === 'REDEEM_CODE' ? (
                          <div className="text-[11px] text-[#60A5FA] font-medium">Redeem Code (No UID)</div>
                        ) : (
                          <div className="font-mono text-[11px] text-[#8E929E]">PID: {o.playerId}</div>
                        )}
                        {validRedeemCodes.length > 0 && (
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            <div
                              className="text-[11px] font-mono text-[#4ADE80] max-w-[200px] truncate"
                              title={validRedeemCodes.join('\n')}
                            >
                              Code{validRedeemCodes.length > 1 ? `s (${validRedeemCodes.length})` : ''}:{' '}
                              {validRedeemCodes[0]}
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleCopyRowCodes(o)}
                              className="px-1.5 py-0.5 text-[10px] font-medium rounded-[3px] border border-[#22C55E]/35 bg-[#22C55E]/10 hover:bg-[#22C55E]/20 text-[#4ADE80] inline-flex items-center gap-1 whitespace-nowrap"
                            >
                              {copiedRowId === o.id ? (
                                <>
                                  <Check className="w-2.5 h-2.5" />
                                  Copied!
                                </>
                              ) : (
                                <>
                                  <Copy className="w-2.5 h-2.5" />
                                  Copy Code{validRedeemCodes.length > 1 ? 's' : ''}
                                </>
                              )}
                            </button>
                          </div>
                        )}
                        {o.playerNickname && (
                          <div className="text-[11px] text-[#4ADE80]">Player: {o.playerNickname}</div>
                        )}
                        {isThTimeoutMissingId && (
                          <div className="mt-1 px-2 py-1 rounded-[4px] border border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[11px] text-[#FDE68A] flex items-start gap-1.5 max-w-[260px]">
                            <AlertTriangle className="w-3.5 h-3.5 text-[#FBBF24] shrink-0 mt-0.5" />
                            <span>Check TH Gamers panel before retrying (possible duplicate).</span>
                          </div>
                        )}
                        {diagnostics.humanNote && (
                          <div
                            className={`text-[11px] mt-0.5 max-w-[230px] truncate ${
                              o.orderStatus === 'COMPLETED' ? 'text-[#8E929E]' : 'text-[#D4D6DC]'
                            }`}
                            title={diagnostics.humanNote}
                          >
                            {diagnostics.humanNote}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <div className="flex flex-col gap-0.5 items-start">
                          <StatusTag label={routeBadgeLabel(o.routingTarget)} tone="neutral" />
                          {o.providerUsed && <StatusTag label={o.providerUsed} tone="accent" />}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#F4F4F5] align-top">
                        <div>{formatPkr(o.unitPriceSnapshot)}</div>
                        {o.providerCostUsd !== null && (
                          <div className="text-[11px] text-[#8E929E]">Cost {formatUsd(o.providerCostUsd)}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <div className="flex flex-col gap-1 items-start">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-[4px] border text-[11.5px] font-medium whitespace-nowrap ${pillClass}`}
                          >
                            {statusPill.label}
                          </span>
                          {statusPill.sublabel && (
                            <div className="text-[11px] font-mono text-[#A1A5B0]">
                              {statusPill.sublabel}
                            </div>
                          )}
                          {o.paymentMethodName && (
                            <div className="text-[11px] text-[#8E929E]">{o.paymentMethodName}</div>
                          )}
                          {o.orderStatus !== 'CANCELLED' && o.refundedUsd > 0 && (
                            <div className="text-[11px] font-mono text-[#4ADE80]">
                              Refunded {formatPkr(o.refundedUsd)}
                            </div>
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
                      <td className="py-2.5 px-3 font-mono text-[11px] text-[#8E929E] tabular-nums whitespace-nowrap align-top">
                        {formatTimestamp(o.createdAt)}
                      </td>
                      <td className="py-2.5 px-4 text-right align-top">
                        <div className="inline-flex flex-wrap justify-end items-center gap-1.5">
                          {(o.orderSource === 'ADMIN_DIRECT' || o.customerId === 'ADMIN_DIRECT') &&
                            o.orderStatus === 'COMPLETED' &&
                            !o.isBulkOrder &&
                            o.receiptType &&
                            o.receiptType !== 'NONE' &&
                            o.playerId !== 'REDEEM_CODE' && (
                              <button
                                type="button"
                                onClick={() => handleOpenReceipt(o)}
                                className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#2563EB]/45 bg-[#2563EB]/10 hover:bg-[#2563EB]/20 text-[#93C5FD] inline-flex items-center gap-1 whitespace-nowrap"
                              >
                                <ReceiptText className="w-3 h-3" />
                                Get Receipt
                              </button>
                            )}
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
                              disabled={isBusy}
                              onClick={() => dispatchToProvider(o, false)}
                              className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#2563EB]/40 text-[#60A5FA] hover:bg-[#2563EB]/10 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                            >
                              <Send className="w-3 h-3" />
                              Dispatch
                            </button>
                          )}
                          {isThTimeoutMissingId && o.paymentStatus === 'APPROVED' && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  setTimeoutResolveModal({
                                    order: o,
                                    mode: 'ATTACH_AND_COMPLETE',
                                    providerOrderId: '',
                                    notes: '',
                                    deliveryCodesText: validRedeemCodes.join('\n'),
                                    allowRetry: true,
                                    logApiSpend: false,
                                    spendAmountUsd:
                                      o.providerCostUsd !== null && o.providerCostUsd > 0
                                        ? String((o.providerCostUsd / 100).toFixed(4))
                                        : '',
                                    spendKind: 'DIFF_ALLOCATION',
                                    spendCategory: 'RETRY_OR_CONFLICT',
                                  })
                                }
                                className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#22C55E]/45 bg-[#22C55E]/10 hover:bg-[#22C55E]/20 disabled:opacity-50 text-[#4ADE80] inline-flex items-center gap-1 whitespace-nowrap"
                              >
                                <Link2 className="w-3 h-3" />
                                Attach Supplier ID & Mark Completed
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  setTimeoutResolveModal({
                                    order: o,
                                    mode: 'CONFIRM_NOT_PLACED',
                                    providerOrderId: '',
                                    notes: '',
                                    deliveryCodesText: '',
                                    allowRetry: true,
                                    logApiSpend: false,
                                    spendAmountUsd: '',
                                    spendKind: 'DIFF_ALLOCATION',
                                    spendCategory: 'RETRY_OR_CONFLICT',
                                  })
                                }
                                className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#F59E0B]/45 bg-[#F59E0B]/10 hover:bg-[#F59E0B]/20 disabled:opacity-50 text-[#FBBF24] inline-flex items-center gap-1 whitespace-nowrap"
                              >
                                <RotateCcw className="w-3 h-3" />
                                Confirm Not Placed (Allow Retry)
                              </button>
                            </>
                          )}
                          {canVerifyOrSync && !isThTimeoutMissingId && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => syncProviderStatus(o.id)}
                              className={`px-2 py-1 text-[11px] font-medium rounded-[4px] border disabled:opacity-50 whitespace-nowrap ${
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
                              disabled={isBusy}
                              onClick={() => updateOrderStatus(o.id, 'MANUAL_PROCESSING')}
                              className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#F59E0B]/35 text-[#FBBF24] hover:bg-[#F59E0B]/10 disabled:opacity-50 whitespace-nowrap"
                            >
                              Manual
                            </button>
                          )}
                          {canMutate && o.paymentStatus === 'APPROVED' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                const rawNote = o.adminNotes || '';
                                setNoteModalOrder({
                                  order: o,
                                  targetStatus: 'COMPLETED',
                                  notes: isSystemDiagnosticNote(rawNote) ? '' : rawNote,
                                  deliveryCodesText: validRedeemCodes.join('\n'),
                                });
                              }}
                              className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#22C55E]/35 text-[#4ADE80] hover:bg-[#22C55E]/10 disabled:opacity-50 whitespace-nowrap"
                            >
                              Complete
                            </button>
                          )}
                          {canMutate && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                const rawNote = o.adminNotes || '';
                                setNoteModalOrder({
                                  order: o,
                                  targetStatus: 'CANCELLED',
                                  notes: isSystemDiagnosticNote(rawNote) ? '' : rawNote,
                                  deliveryCodesText: '',
                                });
                              }}
                              className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#EF4444]/35 text-[#F87171] hover:bg-[#EF4444]/10 disabled:opacity-50 whitespace-nowrap"
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {isExpanded && diagnostics.hasDetails && (
                      <tr className="bg-[#0B0C0E]/90">
                        <td colSpan={9} className="px-4 sm:px-6 py-3 border-t border-[#1D1F25]">
                          <div className="space-y-2.5 text-[11.5px]">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] font-medium uppercase tracking-wider text-[#8E929E]">
                                Raw Diagnostics & Attempt History
                              </span>
                              {hasSafeRef && (
                                <button
                                  type="button"
                                  onClick={() => void handleCopySupplierRef(o)}
                                  className="px-2 py-0.5 text-[10.5px] font-medium rounded-[3px] border border-[#22242A] bg-[#131417] text-[#D4D6DC] hover:text-white inline-flex items-center gap-1"
                                >
                                  {copiedRefId === o.id ? (
                                    <Check className="w-3 h-3 text-[#4ADE80]" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                  <span>Copy Ref ({o.providerOrderId})</span>
                                </button>
                              )}
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                              {diagnostics.rawErrorCode && (
                                <div className="p-2 rounded-[4px] border border-[#22242A] bg-[#131417]">
                                  <div className="text-[10px] uppercase tracking-wider text-[#71717A]">
                                    Dispatch Error Code
                                  </div>
                                  <div className="font-mono text-[#FCA5A5] mt-0.5 break-all">
                                    {diagnostics.rawErrorCode}
                                  </div>
                                </div>
                              )}
                              {dispatchState === 'IN_FLIGHT' && (
                                <div className="p-2 rounded-[4px] border border-[#22242A] bg-[#131417]">
                                  <div className="text-[10px] uppercase tracking-wider text-[#71717A]">
                                    Dispatch Lock
                                  </div>
                                  <div className="font-mono text-[#FCD34D] mt-0.5 break-all">
                                    IN_FLIGHT ({o.dispatchedSupplier || 'unknown'})
                                  </div>
                                </div>
                              )}
                              {diagnostics.rawReviewReason && (
                                <div className="p-2 rounded-[4px] border border-[#22242A] bg-[#131417] md:col-span-2">
                                  <div className="text-[10px] uppercase tracking-wider text-[#71717A]">
                                    Review Reason
                                  </div>
                                  <div className="font-mono text-[#FDE68A] mt-0.5 break-words whitespace-pre-wrap">
                                    {diagnostics.rawReviewReason}
                                  </div>
                                </div>
                              )}
                              {diagnostics.rawSystemNote && (
                                <div className="p-2 rounded-[4px] border border-[#22242A] bg-[#131417] md:col-span-2">
                                  <div className="text-[10px] uppercase tracking-wider text-[#71717A]">
                                    System Note
                                  </div>
                                  <div className="font-mono text-[#D4D6DC] mt-0.5 break-words whitespace-pre-wrap">
                                    {diagnostics.rawSystemNote}
                                  </div>
                                </div>
                              )}
                            </div>

                            {attempts.length > 0 && (
                              <div className="p-2.5 rounded-[4px] border border-[#22242A] bg-[#131417] space-y-1.5">
                                <div className="text-[10px] uppercase tracking-wider text-[#71717A]">
                                  Supplier Attempts ({attempts.length})
                                </div>
                                <div className="space-y-1">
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
                                    return (
                                      <div
                                        key={`${a.idempotencyKey}-${idx}`}
                                        className="font-mono text-[11px] text-[#D4D6DC] leading-snug break-all border-t border-[#1D1F25] first:border-t-0 pt-1 first:pt-0"
                                      >
                                        <span className={toneClass}>
                                          #{idx + 1} {a.supplier} · {a.status}
                                        </span>
                                        {a.supplierOrderId ? ` · ref=${a.supplierOrderId}` : ''}
                                        {a.errorCode ? ` · code=${a.errorCode}` : ''}
                                        {a.previousErrorCode ? ` (was ${a.previousErrorCode})` : ''}
                                        {a.errorMessage ? ` — ${a.errorMessage}` : ''}
                                        {a.resolvedAt ? ` · resolved=${a.resolvedAt}` : ''}
                                        <div className="text-[10px] text-[#71717A]">
                                          key={a.idempotencyKey}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            {attempts.length === 0 && o.failoverAttempts && o.failoverAttempts.length > 0 && (
                              <div className="p-2.5 rounded-[4px] border border-[#22242A] bg-[#131417] space-y-1">
                                <div className="text-[10px] uppercase tracking-wider text-[#71717A]">
                                  Legacy Attempts ({o.failoverAttempts.length})
                                </div>
                                {o.failoverAttempts.map((a, idx) => (
                                  <div
                                    key={`${a.provider}-${idx}`}
                                    className="font-mono text-[11px] text-[#FBBF24] break-words"
                                  >
                                    #{idx + 1} {a.provider} ({a.sku}): {a.error}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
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
                      ? filterValidRedeemCodes(noteModalOrder.deliveryCodesText.split('\n'))
                      : undefined;
                  updateOrderStatus(
                    noteModalOrder.order.id,
                    noteModalOrder.targetStatus,
                    noteModalOrder.notes.trim() || undefined,
                    codes && codes.length > 0 ? codes : undefined
                  );
                }}
                className={`h-8 px-3 text-[12px] font-medium text-white rounded-[4px] disabled:opacity-50 ${
                  noteModalOrder.targetStatus === 'COMPLETED'
                    ? 'bg-[#16A34A] hover:bg-[#15803D]'
                    : 'bg-[#DC2626] hover:bg-[#B91C1C]'
                }`}
              >
                {busyId === noteModalOrder.order.id ? 'Saving...' : 'Confirm'}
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
      {timeoutResolveModal && (
        <div
          className="fixed inset-0 z-[60] bg-black/75 flex items-center justify-center p-4"
          onClick={() => setTimeoutResolveModal(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[460px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5 space-y-3.5"
          >
            <div>
              <h3 className="text-[14px] font-semibold text-[#F4F4F5]">
                {timeoutResolveModal.mode === 'ATTACH_AND_COMPLETE'
                  ? 'Attach Supplier ID & Mark Completed'
                  : 'Confirm Not Placed (TH Gamers)'}
              </h3>
              <p className="text-[12px] font-mono text-[#8E929E] mt-0.5">
                {timeoutResolveModal.order.orderCode} · {timeoutResolveModal.order.packageName}
              </p>
            </div>

            <div className="px-3 py-2 rounded-[4px] border border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[12px] text-[#FDE68A] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" />
              <span>
                Timed out via proxy — verify in the TH Gamers panel first to avoid duplicate charges.
              </span>
            </div>

            {timeoutResolveModal.mode === 'ATTACH_AND_COMPLETE' ? (
              <>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">
                    TH Gamers Order / Reference ID (Optional)
                  </label>
                  <input
                    type="text"
                    value={timeoutResolveModal.providerOrderId}
                    onChange={(e) =>
                      setTimeoutResolveModal({ ...timeoutResolveModal, providerOrderId: e.target.value })
                    }
                    placeholder="e.g. TH-123456 or trx_id"
                    className="w-full h-9 px-2.5 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>

                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">
                    Redeem / Voucher Code(s) (Optional, one per line)
                  </label>
                  <textarea
                    rows={2}
                    value={timeoutResolveModal.deliveryCodesText}
                    onChange={(e) =>
                      setTimeoutResolveModal({ ...timeoutResolveModal, deliveryCodesText: e.target.value })
                    }
                    placeholder="Paste code(s) if applicable..."
                    className="w-full p-2.5 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#4ADE80] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>

                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">
                    Resolution Note (Optional)
                  </label>
                  <textarea
                    rows={2}
                    value={timeoutResolveModal.notes}
                    onChange={(e) =>
                      setTimeoutResolveModal({ ...timeoutResolveModal, notes: e.target.value })
                    }
                    placeholder="Confirmed delivered in TH Gamers dashboard..."
                    className="w-full p-2.5 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>

                <div className="p-2.5 rounded-[4px] border border-[#22242A] bg-[#0B0C0E] space-y-2">
                  <label className="inline-flex items-center gap-2 text-[12px] text-[#D4D6DC] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={timeoutResolveModal.logApiSpend}
                      onChange={(e) =>
                        setTimeoutResolveModal({ ...timeoutResolveModal, logApiSpend: e.target.checked })
                      }
                      className="w-3.5 h-3.5 accent-[#2563EB]"
                    />
                    Log USD/USDT spend in API Spend Ledger (optional)
                  </label>
                  {timeoutResolveModal.logApiSpend && (
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <input
                        type="number"
                        step="0.0001"
                        min="0"
                        value={timeoutResolveModal.spendAmountUsd}
                        onChange={(e) =>
                          setTimeoutResolveModal({ ...timeoutResolveModal, spendAmountUsd: e.target.value })
                        }
                        placeholder="USD / USDT amount"
                        className="h-8 px-2 text-[12px] font-mono bg-[#131417] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                      />
                      <select
                        value={timeoutResolveModal.spendCategory}
                        onChange={(e) =>
                          setTimeoutResolveModal({
                            ...timeoutResolveModal,
                            spendCategory: e.target.value as typeof timeoutResolveModal.spendCategory,
                          })
                        }
                        className="h-8 px-2 text-[11px] bg-[#131417] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                      >
                        <option value="RETRY_OR_CONFLICT">Retry / Conflict</option>
                        <option value="MANUAL_ORDER">Manual Order</option>
                        <option value="FEE_OR_SLIPPAGE">Fee / Slippage</option>
                        <option value="EXTERNAL_TRANSFER">External Transfer</option>
                        <option value="OTHER">Other</option>
                      </select>
                    </div>
                  )}
                  <p className="text-[11px] text-[#71717A]">
                    Historical profit snapshots on this order are never recalculated.
                  </p>
                </div>
              </>
            ) : (
              <>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">
                    Verification Note (Required)
                  </label>
                  <textarea
                    rows={3}
                    value={timeoutResolveModal.notes}
                    onChange={(e) =>
                      setTimeoutResolveModal({ ...timeoutResolveModal, notes: e.target.value })
                    }
                    placeholder="Checked TH Gamers panel by trxid and Player ID — order was NOT created."
                    className="w-full p-2.5 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div className="space-y-2 text-[12px] text-[#D4D6DC]">
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="notPlacedOutcome"
                      checked={timeoutResolveModal.allowRetry}
                      onChange={() =>
                        setTimeoutResolveModal({ ...timeoutResolveModal, allowRetry: true })
                      }
                      className="mt-0.5 accent-[#2563EB]"
                    />
                    <span>
                      <strong>Allow Manual Retry (Re-queue):</strong> Moves order back to{' '}
                      <span className="font-mono">QUEUED</span> so you can manually click Dispatch (never auto-retries).
                    </span>
                  </label>
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="notPlacedOutcome"
                      checked={!timeoutResolveModal.allowRetry}
                      onChange={() =>
                        setTimeoutResolveModal({ ...timeoutResolveModal, allowRetry: false })
                      }
                      className="mt-0.5 accent-[#EF4444]"
                    />
                    <span>
                      <strong>Cancel & Refund Order:</strong> Marks order{' '}
                      <span className="font-mono">CANCELLED</span> and refunds customer wallet if eligible.
                    </span>
                  </label>
                </div>
              </>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setTimeoutResolveModal(null)}
                className="h-8 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId === timeoutResolveModal.order.id}
                onClick={() => void submitTimeoutResolution()}
                className={`h-8 px-3 text-[12px] font-medium text-white rounded-[4px] disabled:opacity-50 ${
                  timeoutResolveModal.mode === 'ATTACH_AND_COMPLETE'
                    ? 'bg-[#16A34A] hover:bg-[#15803D]'
                    : timeoutResolveModal.allowRetry
                      ? 'bg-[#D97706] hover:bg-[#B45309]'
                      : 'bg-[#DC2626] hover:bg-[#B91C1C]'
                }`}
              >
                {busyId === timeoutResolveModal.order.id
                  ? 'Saving...'
                  : timeoutResolveModal.mode === 'ATTACH_AND_COMPLETE'
                    ? 'Attach ID & Complete'
                    : timeoutResolveModal.allowRetry
                      ? 'Confirm & Allow Manual Retry'
                      : 'Confirm & Cancel Order'}
              </button>
            </div>
          </div>
        </div>
      )}
      <CustomerReceiptModal
        open={receiptModalOpen}
        loading={receiptLoading}
        orderCode={receiptOrderCode}
        receipt={receiptPayload}
        errorMessage={receiptError}
        onClose={() => setReceiptModalOpen(false)}
      />
    </section>
  );
}
