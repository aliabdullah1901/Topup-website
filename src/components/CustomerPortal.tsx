import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Check,
  ClipboardList,
  Copy,
  CreditCard,
  LogOut,
  MessageSquare,
  Plus,
  ReceiptText,
  RefreshCw,
  Search,
  Send,
  ShoppingBag,
  ShoppingCart,
  Store,
  Upload,
  User,
  X,
} from 'lucide-react';
import { apiFetch, ApiError, apiUrl, formatPkr, formatTimestamp } from '../lib/api';
import { filterValidRedeemCodes } from '../lib/deliveryCodes';
import {
  fetchPublicManualNotices,
  getPausedNoticeForPack,
} from '../lib/noticeUtils';
import { clearAllRecentPlayers } from '../lib/recentPlayers';
import { buildWhatsAppSupportUrl } from '../lib/supportPrefill';
import type {
  CartItem,
  CustomerOrder,
  CustomerPackage,
  CustomerSessionUser,
  DeliveryEtaItem,
  DynamicCategoryGroup,
  OrderMessage,
  PaymentMethodRecord,
  PublicManualNoticesResponse,
  WalletTransaction,
} from '../types/portal';
import type { ReceiptOrderPayload } from '../types/receipt';
import { CartView } from './CartView';
import { CustomerOrderModal } from './CustomerOrderModal';
import { CustomerReceiptModal } from './CustomerReceiptModal';
import { ManualNoticesBanner } from './ManualNoticesBanner';
import { formatLabel, orderStatusTone, paymentStatusTone, StatusTag } from './StatusTag';

interface CustomerPortalProps {
  user: CustomerSessionUser;
  onRefreshSession: () => Promise<void>;
  onLogout: () => Promise<void>;
}

type StoreTab = 'store' | 'cart' | 'orders' | 'billing' | 'account';

function generateReqId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function dedupeProductLabel(name: string): string {
  const clean = String(name || '').trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  const words = clean.split(' ');
  const out: string[] = [];
  for (const w of words) {
    if (out.length === 0 || out[out.length - 1].toLowerCase() !== w.toLowerCase()) {
      out.push(w);
    }
  }
  return out.join(' ');
}

function ProductThumb({ item }: { item: CustomerPackage }) {
  const [imgFailed, setImgFailed] = useState(false);
  const displayTitle = dedupeProductLabel(item.name);

  if (item.imageUrl && !imgFailed) {
    return (
      <div className="aspect-[16/10] w-full bg-[#0B0C0E] overflow-hidden border-b border-[#22242A]">
        <img
          src={item.imageUrl}
          alt={displayTitle}
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover"
          loading="lazy"
        />
      </div>
    );
  }

  return (
    <div className="aspect-[16/10] w-full bg-[#0E1014] border-b border-[#22242A] flex flex-col items-center justify-center px-4 text-center">
      <div className="text-[11px] uppercase tracking-[0.14em] text-[#71717A] mb-1">
        {item.category}
      </div>
      <div className="text-[17px] font-semibold text-[#E4E4E7] tracking-tight leading-snug line-clamp-2">
        {displayTitle}
      </div>
    </div>
  );
}

export function CustomerPortal({ user, onRefreshSession, onLogout }: CustomerPortalProps) {
  const [tab, setTab] = useState<StoreTab>('store');
  const [categoryGroups, setCategoryGroups] = useState<DynamicCategoryGroup[]>([]);
  const [activeCategoryId, setActiveCategoryId] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'DEFAULT' | 'PRICE_ASC' | 'PRICE_DESC' | 'NAME_ASC'>('DEFAULT');
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodRecord[]>([]);
  const [manualNotices, setManualNotices] = useState<PublicManualNoticesResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Checkout Modal State (delegated to shared CustomerOrderModal)
  const [selectedPkg, setSelectedPkg] = useState<CustomerPackage | null>(null);
  const [selectedPaymentMethodId, setSelectedPaymentMethodId] = useState('');
  const [checkoutFocusCart, setCheckoutFocusCart] = useState(false);

  // Cart State (persisted per user in localStorage)
  const cartStorageKey = `topupstore_cart_${user.id}`;
  const [cart, setCart] = useState<CartItem[]>(() => {
    try {
      const raw = localStorage.getItem(`topupstore_cart_${user.id}`);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(cartStorageKey, JSON.stringify(cart));
    } catch {
      // Ignore storage quota errors
    }
  }, [cart, cartStorageKey]);

  // Billing (Deposit / Payment Clear) State
  const [amountInput, setAmountInput] = useState('');
  const [screenshotUrl, setScreenshotUrl] = useState('');
  const [uploadingScreenshot, setUploadingScreenshot] = useState(false);
  const [submittingBilling, setSubmittingBilling] = useState(false);
  const billingReqIdRef = useRef<string>(generateReqId());
  const uploadBusyRef = useRef(false);
  const submittingBillingRef = useRef(false);

  // Password Change State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  // Order Chat Drawer State
  const [chatOrder, setChatOrder] = useState<CustomerOrder | null>(null);
  const [chatMessages, setChatMessages] = useState<OrderMessage[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [zoomQr, setZoomQr] = useState<string | null>(null);

  // On-demand Receipt Modal State
  const [receiptModalOpen, setReceiptModalOpen] = useState(false);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptOrderCode, setReceiptOrderCode] = useState('');
  const [receiptPayload, setReceiptPayload] = useState<ReceiptOrderPayload | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);

  const handleOpenReceipt = useCallback(async (ord: CustomerOrder) => {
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
      }>(`/api/v1/customer/orders/${ord.id}/receipt`, { method: 'POST' });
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

  const notify = useCallback((tone: 'success' | 'error', text: string) => {
    setNotice({ tone, text });
    window.setTimeout(() => {
      setNotice((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const loadPortalData = useCallback(async () => {
    setLoading(true);
    try {
      const [pkgRes, ordRes, txRes, pmRes, noticeRes] = await Promise.all([
        apiFetch<{ categories: DynamicCategoryGroup[] }>('/api/v1/customer/packages'),
        apiFetch<{ orders: CustomerOrder[] }>('/api/v1/customer/orders'),
        apiFetch<{ transactions: WalletTransaction[] }>('/api/v1/customer/wallet/transactions'),
        apiFetch<{ paymentMethods: PaymentMethodRecord[] }>('/api/v1/customer/payment-methods'),
        fetchPublicManualNotices(),
      ]);
      setCategoryGroups(
        (pkgRes.categories || []).map((group) => ({
          ...group,
          items: (group.items || []).filter(
            (item) => item.visibilityMode !== 'ADMIN_ONLY_TEMP'
          ),
        }))
      );
      setOrders(ordRes.orders || []);
      setTransactions(txRes.transactions || []);
      setManualNotices(noticeRes);
      const methods = pmRes.paymentMethods || [];
      setPaymentMethods(methods);
      setSelectedPaymentMethodId((prev) =>
        prev && methods.some((m) => m.id === prev) ? prev : methods[0]?.id || ''
      );
    } catch (err) {
      notify('error', err instanceof ApiError ? err.message : 'Unable to load store right now.');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    loadPortalData();
  }, [loadPortalData]);

  const [etaByPackageId, setEtaByPackageId] = useState<Record<string, DeliveryEtaItem>>({});

  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/api/v1/public/delivery-etas'))
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data || !Array.isArray(data.items)) return;
        const map: Record<string, DeliveryEtaItem> = {};
        for (const item of data.items) {
          if (item && typeof item.packageId === 'string') {
            map[item.packageId] = item;
          }
        }
        setEtaByPackageId(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep manual notices fresh for already-open customer tabs without full reload
  useEffect(() => {
    let cancelled = false;
    const refreshNotices = () => {
      fetchPublicManualNotices().then((data) => {
        if (!cancelled) setManualNotices(data);
      });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshNotices();
    };
    window.addEventListener('focus', refreshNotices);
    document.addEventListener('visibilitychange', onVisibility);
    const intervalId = window.setInterval(refreshNotices, 60_000);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', refreshNotices);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(intervalId);
    };
  }, []);

  // Keep wallet balance, orders, and transactions fresh on focus and while any order or deposit is pending
  const ordersSnapshotRef = useRef<string>('');
  const txSnapshotRef = useRef<string>('');
  useEffect(() => {
    const orderSnap = orders
      .map((o) => `${o.id}:${o.orderStatus}:${o.paymentStatus}:${o.refundStatus || ''}:${o.refundedUsd || 0}`)
      .join('|');
    const txSnap = transactions
      .map((t) => `${t.id}:${t.status}:${t.amount}`)
      .join('|');
    ordersSnapshotRef.current = orderSnap;
    txSnapshotRef.current = txSnap;

    const hasPendingOrder = orders.some(
      (o) =>
        o.orderStatus === 'PENDING_PAYMENT' ||
        o.orderStatus === 'QUEUED' ||
        o.orderStatus === 'MANUAL_PROCESSING'
    );
    const hasPendingTx = transactions.some((t) => t.status === 'PENDING_VERIFICATION');

    let cancelled = false;
    const syncState = async (forceSession = false) => {
      if (cancelled || document.hidden) return;
      try {
        const [ordRes, txRes] = await Promise.all([
          apiFetch<{ orders: CustomerOrder[] }>('/api/v1/customer/orders'),
          apiFetch<{ transactions: WalletTransaction[] }>('/api/v1/customer/wallet/transactions'),
        ]);
        if (cancelled) return;
        const nextOrders = ordRes.orders || [];
        const nextTxs = txRes.transactions || [];
        const nextOrderSnap = nextOrders
          .map((o) => `${o.id}:${o.orderStatus}:${o.paymentStatus}:${o.refundStatus || ''}:${o.refundedUsd || 0}`)
          .join('|');
        const nextTxSnap = nextTxs
          .map((t) => `${t.id}:${t.status}:${t.amount}`)
          .join('|');
        const changed = nextOrderSnap !== ordersSnapshotRef.current || nextTxSnap !== txSnapshotRef.current;
        if (nextOrderSnap !== ordersSnapshotRef.current) setOrders(nextOrders);
        if (nextTxSnap !== txSnapshotRef.current) setTransactions(nextTxs);
        if (changed || forceSession) {
          onRefreshSession().catch(() => {});
        }
      } catch {
        // Silent retry on next interval / focus
      }
    };

    const onFocus = () => void syncState(true);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void syncState(true);
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);

    const timer =
      hasPendingOrder || hasPendingTx
        ? window.setInterval(() => void syncState(false), 8000)
        : null;

    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [orders, transactions, onRefreshSession]);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const chatMessagesSnapRef = useRef<string>('');
  const activeChatOrderId = chatOrder?.id || null;

  useEffect(() => {
    chatMessagesSnapRef.current = chatMessages.map((m) => m.id).join('|');
  }, [chatMessages]);

  useEffect(() => {
    if (!activeChatOrderId) return;
    let cancelled = false;
    let fetching = false;

    const refreshQuietly = async () => {
      if (cancelled || fetching || document.hidden) return;
      fetching = true;
      try {
        const res = await apiFetch<{ messages: OrderMessage[] }>(
          `/api/v1/customer/orders/${activeChatOrderId}/messages`
        );
        if (cancelled) return;
        const next = res.messages || [];
        const nextSnap = next.map((m) => m.id).join('|');
        if (nextSnap !== chatMessagesSnapRef.current) {
          chatMessagesSnapRef.current = nextSnap;
          setChatMessages(next);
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

  const loadOrderChat = useCallback(
    async (orderId: string) => {
      setChatLoading(true);
      try {
        const res = await apiFetch<{ messages: OrderMessage[] }>(
          `/api/v1/customer/orders/${orderId}/messages`
        );
        const list = res.messages || [];
        chatMessagesSnapRef.current = list.map((m) => m.id).join('|');
        setChatMessages(list);
        window.setTimeout(() => {
          chatEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
        }, 50);
      } catch (err) {
        notify('error', err instanceof ApiError ? err.message : 'Could not load messages.');
      } finally {
        setChatLoading(false);
      }
    },
    [notify]
  );

  function openChat(order: CustomerOrder) {
    setChatOrder(order);
    setChatMessages([]);
    chatMessagesSnapRef.current = '';
    setChatInput('');
    loadOrderChat(order.id);
  }

  async function handleSendChat(e: FormEvent) {
    e.preventDefault();
    if (!chatOrder || !chatInput.trim()) return;
    setSendingChat(true);
    try {
      const res = await apiFetch<{ message: OrderMessage }>(
        `/api/v1/customer/orders/${chatOrder.id}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({ message: chatInput.trim() }),
        }
      );
      setChatMessages((prev) => {
        if (prev.some((m) => m.id === res.message.id)) return prev;
        const next = [...prev, res.message];
        chatMessagesSnapRef.current = next.map((m) => m.id).join('|');
        return next;
      });
      setChatInput('');
      window.setTimeout(() => {
        chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      }, 50);
    } catch (err) {
      notify('error', err instanceof ApiError ? err.message : 'Could not send message.');
    } finally {
      setSendingChat(false);
    }
  }

  function handleCopy(key: string, value: string) {
    navigator.clipboard.writeText(value).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1500);
  }

  const visibleGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return categoryGroups
      .filter((g) => activeCategoryId === 'ALL' || g.id === activeCategoryId)
      .map((g) => {
        const filtered = g.items.filter(
          (i) =>
            !q ||
            i.name.toLowerCase().includes(q) ||
            (i.subtitle || '').toLowerCase().includes(q) ||
            i.category.toLowerCase().includes(q) ||
            (i.notes || '').toLowerCase().includes(q)
        );
        const sorted = [...filtered].sort((a, b) => {
          if (sortBy === 'PRICE_ASC') return a.price - b.price;
          if (sortBy === 'PRICE_DESC') return b.price - a.price;
          if (sortBy === 'NAME_ASC') return a.name.localeCompare(b.name);
          return 0;
        });
        return { ...g, items: sorted };
      })
      .filter((g) => (activeCategoryId === 'ALL' ? g.items.length > 0 || !q : true));
  }, [categoryGroups, activeCategoryId, searchQuery, sortBy]);

  const totalProducts = useMemo(
    () => categoryGroups.reduce((acc, g) => acc + g.items.length, 0),
    [categoryGroups]
  );

  const totalCartOrders = useMemo(
    () => cart.reduce((sum, item) => sum + item.quantity, 0),
    [cart]
  );

  const cartUniqueIds = useMemo(
    () => Array.from(new Set(cart.map((item) => item.playerId).filter((id) => id !== 'REDEEM_CODE'))),
    [cart]
  );

  const addItemsToCart = useCallback(
    (entries: Array<{ pkg: CustomerPackage; playerId: string; quantity: number }>) => {
      setCart((prev) => {
        const next = [...prev];
        for (const entry of entries) {
          const cleanId = entry.playerId.trim();
          if (cleanId.length < 3 || entry.quantity < 1) continue;
          const existingIdx = next.findIndex(
            (item) => item.packageId === entry.pkg.id && item.playerId === cleanId
          );
          if (existingIdx >= 0) {
            next[existingIdx] = {
              ...next[existingIdx],
              quantity: Math.min(100, next[existingIdx].quantity + entry.quantity),
              unitPrice: entry.pkg.price,
              packageName: entry.pkg.name,
            };
          } else {
            const knownNick = next.find((item) => item.playerId === cleanId && item.playerNickname)
              ?.playerNickname;
            next.push({
              id: generateReqId(),
              packageId: entry.pkg.id,
              packageName: entry.pkg.name,
              category: entry.pkg.category,
              unitPrice: entry.pkg.price,
              imageUrl: entry.pkg.imageUrl,
              playerId: cleanId,
              quantity: Math.min(100, entry.quantity),
              enableNameVerification: entry.pkg.enableNameVerification,
              requiresPlayerId: entry.pkg.requiresPlayerId !== false,
              playerNickname: knownNick || null,
            });
          }
        }
        return next;
      });
    },
    []
  );

  const updateCartQty = useCallback((itemId: string, nextQty: number) => {
    setCart((prev) => {
      if (nextQty <= 0) return prev.filter((item) => item.id !== itemId);
      return prev.map((item) =>
        item.id === itemId ? { ...item, quantity: Math.min(100, nextQty) } : item
      );
    });
  }, []);

  const removeCartItem = useCallback((itemId: string) => {
    setCart((prev) => prev.filter((item) => item.id !== itemId));
  }, []);

  const removeCartPlayerIdGroup = useCallback((pid: string) => {
    setCart((prev) => prev.filter((item) => item.playerId !== pid));
  }, []);

  const clearCart = useCallback(() => {
    setCart([]);
  }, []);

  const updateCartPlayerNickname = useCallback((pid: string, nickname: string) => {
    setCart((prev) =>
      prev.map((item) => (item.playerId === pid ? { ...item, playerNickname: nickname } : item))
    );
  }, []);

  const handleCartOrderSuccess = useCallback(
    async (placedOrders: CustomerOrder[], insufficientFallback: boolean) => {
      await Promise.all([loadPortalData(), onRefreshSession()]);
      const count = placedOrders.length;
      if (insufficientFallback) {
        notify(
          'success',
          count > 1
            ? `${count} cart orders received for manual review. Check Messages for payment details.`
            : `Order ${placedOrders[0].orderCode} received for manual review.`
        );
        setTab('orders');
        if (placedOrders[0]) openChat(placedOrders[0]);
      } else {
        notify(
          'success',
          count > 1
            ? `${count} orders placed from cart.`
            : `Order ${placedOrders[0].orderCode} placed.`
        );
        setTab('orders');
      }
    },
    [loadPortalData, onRefreshSession, notify]
  );

  const packNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const group of categoryGroups) {
      for (const pkg of group.items) {
        map.set(pkg.id, dedupeProductLabel(pkg.name));
      }
    }
    return map;
  }, [categoryGroups]);

  function openCheckout(pkg: CustomerPackage, focusCart = false) {
    setSelectedPkg(pkg);
    setCheckoutFocusCart(focusCart);
    setSelectedPaymentMethodId((prev) =>
      prev && paymentMethods.some((m) => m.id === prev) ? prev : paymentMethods[0]?.id || ''
    );
  }

  async function handleCustomerOrderPlaced(res: {
    order: CustomerOrder;
    orders?: CustomerOrder[];
    insufficientFallback?: boolean;
  }) {
    const count = res.orders?.length || 1;
    await Promise.all([loadPortalData(), onRefreshSession()]);
    setTab('orders');
    if (res.insufficientFallback) {
      notify(
        'success',
        count > 1
          ? `${count} orders received for manual review. Check Messages for payment details.`
          : `Order ${res.order.orderCode} received for manual review. Check Messages for payment details.`
      );
      openChat(res.order);
    } else {
      notify(
        'success',
        count > 1 ? `${count} bulk orders placed.` : `Order ${res.order.orderCode} placed.`
      );
    }
  }

  function uploadReceiptFile(
    e: ChangeEvent<HTMLInputElement>,
    onSuccess: (url: string) => void,
    setBusy: (busy: boolean) => void
  ) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || uploadBusyRef.current) return;
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      notify('error', 'Upload a PNG, JPG, WebP, or GIF screenshot.');
      return;
    }
    if (file.size > 2_500_000) {
      notify('error', 'Screenshot must be smaller than 2.5 MB.');
      return;
    }
    uploadBusyRef.current = true;
    setBusy(true);
    const reader = new FileReader();
    reader.onerror = () => {
      uploadBusyRef.current = false;
      setBusy(false);
      notify('error', 'Could not read the selected image file. Please try again.');
    };
    reader.onabort = () => {
      uploadBusyRef.current = false;
      setBusy(false);
    };
    reader.onload = async () => {
      try {
        if (typeof reader.result !== 'string') {
          throw new Error('Could not read the selected image file.');
        }
        const res = await apiFetch<{ url: string; warning?: string }>('/api/v1/customer/upload-screenshot', {
          method: 'POST',
          body: JSON.stringify({
            dataUrl: reader.result,
            fileName: 'payment-proof',
            folder: '/topupstore/receipts',
          }),
        });
        onSuccess(res.url);
      } catch (err) {
        notify('error', err instanceof ApiError ? err.message : 'Could not upload screenshot.');
      } finally {
        uploadBusyRef.current = false;
        setBusy(false);
      }
    };
    try {
      reader.readAsDataURL(file);
    } catch {
      uploadBusyRef.current = false;
      setBusy(false);
      notify('error', 'Could not read the selected image file. Please try again.');
    }
  }

  function handleScreenshotUpload(e: ChangeEvent<HTMLInputElement>) {
    uploadReceiptFile(e, setScreenshotUrl, setUploadingScreenshot);
  }

  async function handleBillingSubmit(e: FormEvent) {
    e.preventDefault();
    if (submittingBillingRef.current || uploadingScreenshot) return;
    const num = Number(amountInput);
    if (!Number.isFinite(num) || num <= 0) {
      notify('error', 'Enter a valid payment amount in PKR.');
      return;
    }
    if (!screenshotUrl) {
      notify('error', 'Please upload your payment receipt screenshot before submitting.');
      return;
    }
    const chosenMethod = paymentMethods.find((m) => m.id === selectedPaymentMethodId);
    const minorUnits = Math.round(num * 100);
    submittingBillingRef.current = true;
    setSubmittingBilling(true);
    try {
      const endpoint =
        user.customerType === 'REGULAR'
          ? '/api/v1/customer/wallet/payment-clear'
          : '/api/v1/customer/wallet/topup';
      await apiFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          amount: minorUnits,
          paymentMethodName: chosenMethod
            ? `${chosenMethod.name} — ${chosenMethod.accountTitle}`
            : undefined,
          screenshotUrl,
          clientRequestId: billingReqIdRef.current,
        }),
      });
      setAmountInput('');
      setScreenshotUrl('');
      billingReqIdRef.current = generateReqId();
      await Promise.all([loadPortalData(), onRefreshSession().catch(() => {})]);
      notify(
        'success',
        user.customerType === 'REGULAR'
          ? 'Payment clear request submitted for confirmation.'
          : 'Deposit request submitted for confirmation.'
      );
    } catch (err) {
      notify('error', err instanceof ApiError ? err.message : 'Submission failed.');
    } finally {
      submittingBillingRef.current = false;
      setSubmittingBilling(false);
    }
  }

  async function handlePasswordUpdate(e: FormEvent) {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      notify('error', 'New passwords do not match.');
      return;
    }
    setSavingPassword(true);
    try {
      await apiFetch('/api/v1/customer/account/password', {
        method: 'POST',
        body: JSON.stringify({
          currentAccessCode: currentPassword,
          newAccessCode: newPassword,
        }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      notify('success', 'Your password has been updated.');
    } catch (err) {
      notify('error', err instanceof ApiError ? err.message : 'Could not update password.');
    } finally {
      setSavingPassword(false);
    }
  }

  const availableCredit = Math.max(0, user.creditLimit - user.unpaidLedgerBalance);

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#FAFAFA] flex flex-col overflow-x-clip">
      {/* Compact minimal header on mobile (h-12), 3-zone top bar on desktop (h-14) */}
      <header className="sticky top-0 z-30 h-12 md:h-14 bg-[#0B0C0E]/95 backdrop-blur border-b border-[#22242A]">
        <div className="max-w-[1200px] h-full mx-auto px-3.5 md:px-6 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setTab('store')}
            className="text-[15px] md:text-[16px] font-semibold tracking-tight text-[#FAFAFA] whitespace-nowrap shrink-0"
          >
            Candy E Store
          </button>

          {/* Desktop Navigation */}
          <nav className="hidden md:flex items-center gap-2">
            {([
              { id: 'store', label: 'Store' },
              { id: 'cart', label: totalCartOrders > 0 ? `Cart (${totalCartOrders})` : 'Cart' },
              { id: 'orders', label: 'Orders' },
              { id: 'billing', label: user.customerType === 'REGULAR' ? 'Payment Clear' : 'Deposit' },
              { id: 'account', label: 'Account' },
            ] as Array<{ id: StoreTab; label: string }>).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`px-3 py-1.5 text-[13px] font-medium whitespace-nowrap transition-colors border-b-2 ${
                  tab === item.id
                    ? 'border-[#2563EB] text-[#FAFAFA]'
                    : 'border-transparent text-[#A1A1AA] hover:text-[#FAFAFA]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2.5 md:gap-4 shrink-0">
            <div className="text-right">
              <div className="hidden md:block text-[11px] text-[#71717A] leading-tight">
                {user.customerType === 'REGULAR' ? 'Available Credit' : 'Balance'}
              </div>
              <div className="text-[12.5px] md:text-[13px] font-mono tabular-nums font-medium text-[#FAFAFA]">
                {user.customerType === 'REGULAR'
                  ? formatPkr(availableCredit)
                  : formatPkr(user.walletBalance)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                clearAllRecentPlayers();
                void onLogout();
              }}
              aria-label="Sign out"
              className="h-8 w-8 md:w-auto md:px-2.5 text-[12px] text-[#A1A1AA] hover:text-[#FAFAFA] border border-[#22242A] rounded-[4px] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      {manualNotices?.enabled && manualNotices.items.length > 0 && (
        <div className="max-w-[1200px] w-full mx-auto px-3.5 md:px-6 pt-3.5">
          <ManualNoticesBanner
            items={manualNotices.items}
            packNameById={packNameById}
            compact
          />
        </div>
      )}

      {notice && (
        <div className="max-w-[1200px] w-full mx-auto px-4 md:px-6 pt-4">
          <div
            className={`px-4 py-2.5 text-[13px] rounded-[4px] border ${
              notice.tone === 'success'
                ? 'bg-[#132218] border-[#22C55E]/30 text-[#86EFAC]'
                : 'bg-[#261414] border-[#EF4444]/30 text-[#FCA5A5]'
            }`}
          >
            {notice.text}
          </div>
        </div>
      )}

      <main className="flex-1 max-w-[1200px] w-full mx-auto px-3.5 md:px-6 py-5 pb-20 md:pb-8 min-w-0">
        {/* STORE TAB */}
        {tab === 'store' && (
          <div className="space-y-6">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-[#22242A]">
              <div>
                <h1 className="text-[22px] font-semibold tracking-tight">Game Top-Up Store</h1>
                <p className="text-[13px] text-[#71717A] mt-1">
                  Signed in as {user.displayName} ·{' '}
                  {user.customerType === 'REGULAR'
                    ? `Unpaid balance ${formatPkr(user.unpaidLedgerBalance)} of ${formatPkr(user.creditLimit)}`
                    : `Wallet balance ${formatPkr(user.walletBalance)}`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search items..."
                    className="h-9 pl-8 pr-8 w-48 md:w-60 text-[13px] bg-[#131417] border border-[#22242A] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#71717A] hover:text-[#FAFAFA]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as 'DEFAULT' | 'PRICE_ASC' | 'PRICE_DESC' | 'NAME_ASC')}
                  aria-label="Sort items"
                  className="h-9 px-2.5 text-[12px] bg-[#131417] border border-[#22242A] rounded-[4px] text-[#FAFAFA] focus:outline-none focus:border-[#2563EB]"
                >
                  <option value="DEFAULT">Sort: Default</option>
                  <option value="PRICE_ASC">Price: Low to High</option>
                  <option value="PRICE_DESC">Price: High to Low</option>
                  <option value="NAME_ASC">Name: A to Z</option>
                </select>
                <button
                  type="button"
                  onClick={() => {
                    loadPortalData();
                    onRefreshSession();
                  }}
                  aria-label="Refresh store"
                  className="h-9 w-9 flex items-center justify-center bg-[#131417] border border-[#22242A] rounded-[4px] text-[#A1A1AA] hover:text-[#FAFAFA]"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {categoryGroups.length > 0 && (
              <div className="flex items-center gap-2 overflow-x-auto pb-1 border-b border-[#22242A]">
                <button
                  type="button"
                  onClick={() => setActiveCategoryId('ALL')}
                  className={`px-3 pb-2.5 text-[13px] font-medium whitespace-nowrap border-b-2 transition-colors ${
                    activeCategoryId === 'ALL'
                      ? 'border-[#2563EB] text-[#FAFAFA]'
                      : 'border-transparent text-[#71717A] hover:text-[#D4D4D8]'
                  }`}
                >
                  All ({totalProducts})
                </button>
                {categoryGroups.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setActiveCategoryId(cat.id)}
                    className={`px-3 pb-2.5 text-[13px] font-medium whitespace-nowrap border-b-2 transition-colors ${
                      activeCategoryId === cat.id
                        ? 'border-[#2563EB] text-[#FAFAFA]'
                        : 'border-transparent text-[#71717A] hover:text-[#D4D4D8]'
                    }`}
                  >
                    {cat.name} ({cat.items.length})
                  </button>
                ))}
              </div>
            )}

            {loading ? (
              <div className="py-20 text-center text-[13px] text-[#71717A]">Loading store...</div>
            ) : categoryGroups.length === 0 || totalProducts === 0 ? (
              <div className="py-20 text-center bg-[#131417] border border-[#22242A] rounded-[6px]">
                <ShoppingBag className="w-7 h-7 text-[#52525B] mx-auto mb-3" />
                <h2 className="text-[15px] font-medium text-[#FAFAFA]">No products listed yet</h2>
                <p className="text-[13px] text-[#71717A] mt-1">
                  New packages will appear here as soon as the store opens them.
                </p>
              </div>
            ) : visibleGroups.length === 0 ? (
              <div className="py-16 text-center text-[13px] text-[#71717A]">
                No items match your search.
              </div>
            ) : (
              <div className="space-y-10">
                {visibleGroups.map((group) => (
                  <section key={group.id}>
                    <div className="flex items-baseline justify-between mb-4">
                      <h2 className="text-[16px] font-semibold tracking-tight text-[#FAFAFA]">
                        {group.name}
                      </h2>
                      <span className="text-[12px] text-[#71717A] font-mono tabular-nums">
                        {group.items.length} {group.items.length === 1 ? 'item' : 'items'}
                      </span>
                    </div>

                    {group.items.length === 0 ? (
                      <div className="py-8 text-center text-[13px] text-[#71717A] bg-[#131417] border border-[#22242A] rounded-[6px]">
                        Nothing available in this section right now.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        {group.items.map((pkg) => {
                          const packPaused = getPausedNoticeForPack(manualNotices, pkg.id);
                          return (
                          <article
                            key={pkg.id}
                            className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden flex flex-col hover:border-[#323640] transition-colors"
                          >
                            <ProductThumb item={pkg} />
                            <div className="p-4 flex flex-col flex-1">
                              <h3 className="text-[14px] font-semibold text-[#FAFAFA] leading-snug">
                                {pkg.name}
                              </h3>
                              {(pkg.subtitle || pkg.notes) && (
                                <p className="text-[12px] text-[#A1A1AA] mt-1 line-clamp-2">
                                  {pkg.subtitle || pkg.notes}
                                </p>
                              )}
                              {pkg.requiresPlayerId === false ? (
                                <div className="text-[11px] text-[#60A5FA] mt-1">
                                  Redeem code · No Player ID needed
                                </div>
                              ) : (
                                pkg.allowBulkIds && (
                                  <div className="text-[11px] text-[#60A5FA] mt-1">
                                    Supports bulk Player IDs
                                  </div>
                                )
                              )}
                              <div className="mt-auto pt-4 flex items-center justify-between gap-3">
                                <div>
                                  <div className="text-[17px] font-semibold font-mono tabular-nums text-[#FAFAFA]">
                                    {formatPkr(pkg.price)}
                                  </div>
                                  <div
                                    className={`text-[11px] font-medium ${
                                      !pkg.isAvailable || packPaused ? 'text-[#F87171]' : 'text-[#4ADE80]'
                                    }`}
                                  >
                                    {!pkg.isAvailable
                                      ? 'Out of stock'
                                      : packPaused
                                        ? 'Paused'
                                        : 'Available'}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    disabled={!pkg.isAvailable || Boolean(packPaused)}
                                    onClick={() => openCheckout(pkg, true)}
                                    aria-label={`Add ${pkg.name} to cart`}
                                    className="h-9 px-2.5 text-[12px] font-medium border border-[#2A2D35] hover:border-[#2563EB] disabled:opacity-40 text-[#E4E4E7] rounded-[4px] inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                                  >
                                    <ShoppingCart className="w-3.5 h-3.5" />
                                    <span className="hidden sm:inline">Cart</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!pkg.isAvailable}
                                    onClick={() => openCheckout(pkg, false)}
                                    className={`h-9 px-4 text-[13px] font-medium rounded-[4px] transition-colors whitespace-nowrap ${
                                      packPaused
                                        ? 'bg-[#261414] border border-[#EF4444]/40 text-[#FCA5A5] hover:bg-[#331A1A]'
                                        : 'bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#22242A] disabled:text-[#52525B] text-white'
                                    }`}
                                  >
                                    {packPaused ? 'View Note' : 'Buy Now'}
                                  </button>
                                </div>
                              </div>
                            </div>
                          </article>
                          );
                        })}
                      </div>
                    )}
                  </section>
                ))}
              </div>
            )}
          </div>
        )}

        {/* CART TAB */}
        {tab === 'cart' && (
          <CartView
            user={user}
            cart={cart}
            paymentMethods={paymentMethods}
            manualNotices={manualNotices}
            onUpdateQty={updateCartQty}
            onRemoveItem={removeCartItem}
            onRemovePlayerIdGroup={removeCartPlayerIdGroup}
            onClearCart={clearCart}
            onUpdatePlayerNickname={updateCartPlayerNickname}
            onOrderSuccess={handleCartOrderSuccess}
            onUploadReceipt={uploadReceiptFile}
            onCopy={handleCopy}
            copiedKey={copiedKey}
            onZoomImage={setZoomQr}
            onNotify={notify}
            onGoToStore={() => setTab('store')}
          />
        )}

        {/* ORDERS TAB */}
        {tab === 'orders' && (
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-[20px] font-semibold tracking-tight">My Orders</h1>
                <p className="text-[13px] text-[#71717A] mt-0.5">
                  View order progress, delivered codes, and messages from support.
                </p>
              </div>
              <button
                type="button"
                onClick={() => loadPortalData()}
                className="h-8 px-3 text-[12px] text-[#A1A1AA] hover:text-[#FAFAFA] border border-[#22242A] rounded-[4px] inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh
              </button>
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block bg-[#131417] border border-[#22242A] rounded-[6px] overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#22242A] text-[12px] font-medium text-[#71717A]">
                    <th className="py-3 px-4">Order</th>
                    <th className="py-3 px-3">Item</th>
                    <th className="py-3 px-3">Player ID</th>
                    <th className="py-3 px-3 text-right">Amount</th>
                    <th className="py-3 px-3">Payment</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-3">Date</th>
                    <th className="py-3 px-4 text-right">Updates</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#22242A] text-[13px]">
                  {orders.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-14 text-center text-[#71717A]">
                        You have not placed any orders yet.
                      </td>
                    </tr>
                  ) : (
                    orders.map((ord) => (
                      <tr key={ord.id} className="hover:bg-[#191B20]">
                        <td className="py-3 px-4 font-mono text-[12px] text-[#FAFAFA] whitespace-nowrap">
                          {ord.orderCode}
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-medium">{dedupeProductLabel(ord.packageName)}</div>
                          {filterValidRedeemCodes(ord.deliveryCodes).length > 0 && (
                            <div className="mt-1 space-y-1">
                              {filterValidRedeemCodes(ord.deliveryCodes).map((code, idx) => (
                                <button
                                  key={idx}
                                  type="button"
                                  onClick={() => handleCopy(`${ord.id}_${idx}`, code)}
                                  className="text-[11px] font-mono text-[#60A5FA] hover:underline inline-flex items-center gap-1 mr-2"
                                >
                                  {code}
                                  {copiedKey === `${ord.id}_${idx}` ? (
                                    <Check className="w-3 h-3" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                </button>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          {ord.playerId === 'REDEEM_CODE' ? (
                            <div className="text-[12px] text-[#60A5FA] font-medium">Redeem Code</div>
                          ) : (
                            <div className="font-mono text-[12px] text-[#A1A1AA]">{ord.playerId}</div>
                          )}
                          {ord.playerNickname && (
                            <div className="text-[11px] text-[#4ADE80] mt-0.5">{ord.playerNickname}</div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          {formatPkr(ord.unitPriceSnapshot)}
                          {ord.refundStatus === 'NEEDS_MANUAL_CHECK' ? (
                            <div className="text-[11px] text-[#F87171]">
                              Refund pending check
                            </div>
                          ) : ord.refundedUsd > 0 ? (
                            <div className="text-[11px] text-[#4ADE80]">
                              Refunded {formatPkr(ord.refundedUsd)}
                            </div>
                          ) : null}
                        </td>
                        <td className="py-3 px-3">
                          <StatusTag
                            label={formatLabel(ord.paymentStatus)}
                            tone={paymentStatusTone(ord.paymentStatus)}
                          />
                          {ord.paymentMethodName && (
                            <div className="text-[11px] text-[#A1A1AA] mt-1">{ord.paymentMethodName}</div>
                          )}
                          {ord.screenshotUrl && (
                            <button
                              type="button"
                              onClick={() => setZoomQr(ord.screenshotUrl!)}
                              className="mt-0.5 block text-[11px] text-[#60A5FA] hover:underline"
                            >
                              View receipt
                            </button>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <StatusTag
                            label={
                              ord.orderStatus === 'HELD_REVIEW'
                                ? 'Held — Manual Check'
                                : formatLabel(ord.orderStatus)
                            }
                            tone={orderStatusTone(ord.orderStatus)}
                          />
                          {ord.orderStatus === 'CANCELLED' && (
                            <div className="mt-1 space-y-0.5 text-[11px] max-w-[200px]">
                              {ord.cancelReason && (
                                <div className="text-[#FCA5A5] leading-snug">{ord.cancelReason}</div>
                              )}
                              <div className="text-[#8E929E] leading-snug">
                                {ord.refundStatus === 'NEEDS_MANUAL_CHECK'
                                  ? 'Refund is being checked manually.'
                                  : ord.refundedUsd > 0
                                    ? ord.paymentMethod === 'CREDIT_LEDGER'
                                      ? `${formatPkr(ord.refundedUsd)} released from unpaid balance.`
                                      : `${formatPkr(ord.refundedUsd)} refunded to wallet.`
                                    : ord.paymentStatus === 'REJECTED'
                                      ? 'No balance was deducted.'
                                      : 'Balance release updated.'}
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 font-mono text-[12px] text-[#71717A] tabular-nums whitespace-nowrap">
                          <div>{formatTimestamp(ord.createdAt)}</div>
                          {ord.orderStatus === 'COMPLETED' &&
                            typeof ord.durationSeconds === 'number' &&
                            ord.durationSeconds >= 0 && (
                              <div className="text-[10.5px] text-[#4ADE80]">
                                Done in{' '}
                                {ord.durationSeconds < 60
                                  ? `${ord.durationSeconds}s`
                                  : `${Math.floor(ord.durationSeconds / 60)}m ${ord.durationSeconds % 60}s`}
                              </div>
                            )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {ord.orderStatus === 'COMPLETED' &&
                              !ord.isBulkOrder &&
                              ord.receiptType &&
                              ord.receiptType !== 'NONE' &&
                              ord.playerId !== 'REDEEM_CODE' && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenReceipt(ord)}
                                  className="h-7 px-2.5 text-[12px] font-medium border border-[#2563EB]/45 bg-[#2563EB]/10 hover:bg-[#2563EB]/20 text-[#93C5FD] rounded-[4px] inline-flex items-center gap-1.5 whitespace-nowrap"
                                >
                                  <ReceiptText className="w-3.5 h-3.5" />
                                  Get Receipt
                                </button>
                              )}
                            <button
                              type="button"
                              onClick={() => openChat(ord)}
                              className="h-7 px-2.5 text-[12px] font-medium border border-[#2A2D35] hover:border-[#2563EB] text-[#E4E4E7] rounded-[4px] inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <MessageSquare className="w-3.5 h-3.5" />
                              Messages
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Order Cards */}
            <div className="md:hidden bg-[#131417] border border-[#22242A] rounded-[6px] divide-y divide-[#22242A]">
              {orders.length === 0 ? (
                <div className="py-12 px-4 text-center text-[13px] text-[#71717A]">
                  You have not placed any orders yet.
                </div>
              ) : (
                orders.map((ord) => {
                  const canReceipt =
                    ord.orderStatus === 'COMPLETED' &&
                    !ord.isBulkOrder &&
                    ord.receiptType &&
                    ord.receiptType !== 'NONE' &&
                    ord.playerId !== 'REDEEM_CODE';
                  return (
                    <div key={ord.id} className="p-3.5 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-medium text-[#FAFAFA] truncate">
                            {dedupeProductLabel(ord.packageName)}
                          </div>
                          <div className="text-[11px] font-mono text-[#8E929E] mt-0.5">
                            {ord.orderCode} · {formatTimestamp(ord.createdAt)}
                            {ord.orderStatus === 'COMPLETED' &&
                              typeof ord.durationSeconds === 'number' &&
                              ord.durationSeconds >= 0 && (
                                <span className="text-[#4ADE80] ml-1.5">
                                  · Done in{' '}
                                  {ord.durationSeconds < 60
                                    ? `${ord.durationSeconds}s`
                                    : `${Math.floor(ord.durationSeconds / 60)}m ${ord.durationSeconds % 60}s`}
                                </span>
                              )}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-[13px] font-mono tabular-nums font-semibold text-[#FAFAFA]">
                            {formatPkr(ord.unitPriceSnapshot)}
                          </div>
                          {ord.refundStatus === 'NEEDS_MANUAL_CHECK' ? (
                            <div className="text-[10.5px] font-mono text-[#F87171]">
                              Refund check pending
                            </div>
                          ) : ord.refundedUsd > 0 ? (
                            <div className="text-[10.5px] font-mono text-[#4ADE80]">
                              Refunded {formatPkr(ord.refundedUsd)}
                            </div>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[11.5px] font-mono text-[#A1A1AA]">
                          {ord.playerId === 'REDEEM_CODE' ? (
                            <span className="text-[#60A5FA] font-sans font-medium">Redeem Code</span>
                          ) : (
                            <>
                              PID: {ord.playerId}
                              {ord.playerNickname && (
                                <span className="text-[#4ADE80] font-sans ml-1.5">
                                  ({ord.playerNickname})
                                </span>
                              )}
                            </>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <StatusTag
                            label={
                              ord.orderStatus === 'HELD_REVIEW'
                                ? 'Held — Manual Check'
                                : formatLabel(ord.orderStatus)
                            }
                            tone={orderStatusTone(ord.orderStatus)}
                          />
                        </div>
                      </div>

                      {ord.orderStatus === 'CANCELLED' && (
                        <div className="px-2.5 py-2 rounded-[4px] border border-[#EF4444]/35 bg-[#EF4444]/10 text-[11.5px] space-y-0.5">
                          <div className="font-medium text-[#FCA5A5]">
                            {ord.cancelReason || 'Order was cancelled.'}
                          </div>
                          <div className="text-[#D4D6DC]/85">
                            {ord.refundStatus === 'NEEDS_MANUAL_CHECK'
                              ? 'Refund is being checked manually.'
                              : ord.refundedUsd > 0
                                ? ord.paymentMethod === 'CREDIT_LEDGER'
                                  ? `${formatPkr(ord.refundedUsd)} released from your unpaid balance.`
                                  : `${formatPkr(ord.refundedUsd)} refunded to your wallet.`
                                : ord.paymentStatus === 'REJECTED'
                                  ? 'No balance was deducted.'
                                  : 'Balance release updated.'}
                          </div>
                        </div>
                      )}

                      {filterValidRedeemCodes(ord.deliveryCodes).length > 0 && (
                        <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[4px] p-2 space-y-1">
                          {filterValidRedeemCodes(ord.deliveryCodes).map((code, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => handleCopy(`${ord.id}_${idx}`, code)}
                              className="w-full flex items-center justify-between gap-2 text-[11.5px] font-mono text-[#60A5FA]"
                            >
                              <span className="truncate">{code}</span>
                              {copiedKey === `${ord.id}_${idx}` ? (
                                <Check className="w-3.5 h-3.5 shrink-0" />
                              ) : (
                                <Copy className="w-3.5 h-3.5 shrink-0" />
                              )}
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="flex items-center gap-2 pt-0.5">
                        {canReceipt && (
                          <button
                            type="button"
                            onClick={() => handleOpenReceipt(ord)}
                            className="flex-1 h-9 text-[12px] font-medium border border-[#2563EB]/45 bg-[#2563EB]/10 text-[#93C5FD] rounded-[4px] inline-flex items-center justify-center gap-1.5"
                          >
                            <ReceiptText className="w-3.5 h-3.5" />
                            Get Receipt
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openChat(ord)}
                          className="flex-1 h-9 text-[12px] font-medium border border-[#2A2D35] text-[#E4E4E7] rounded-[4px] inline-flex items-center justify-center gap-1.5"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          Messages
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        )}

        {/* BILLING TAB (Deposit for prepaid, Payment Clear for regular) */}
        {tab === 'billing' && (
          <div className="space-y-6">
            <div>
              <h1 className="text-[20px] font-semibold tracking-tight">
                {user.customerType === 'REGULAR' ? 'Payment Clear' : 'Balance Deposit'}
              </h1>
              <p className="text-[13px] text-[#71717A] mt-0.5">
                {user.customerType === 'REGULAR'
                  ? 'Send payment using any account below, then upload your payment screenshot to clear your balance.'
                  : 'Transfer funds using any payment option below, then upload your payment screenshot to add balance.'}
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-5 space-y-4">
                <div className="bg-[#131417] border border-[#22242A] rounded-[6px] p-5">
                  <div className="text-[12px] text-[#71717A]">
                    {user.customerType === 'REGULAR' ? 'Unpaid Balance' : 'Current Wallet Balance'}
                  </div>
                  <div className="text-[28px] font-semibold font-mono tabular-nums mt-1">
                    {user.customerType === 'REGULAR'
                      ? formatPkr(user.unpaidLedgerBalance)
                      : formatPkr(user.walletBalance)}
                  </div>
                  {user.customerType === 'REGULAR' && (
                    <div className="text-[12px] text-[#A1A1AA] mt-1 font-mono tabular-nums">
                      Credit limit {formatPkr(user.creditLimit)} · Available{' '}
                      {formatPkr(availableCredit)}
                    </div>
                  )}
                </div>

                <form
                  onSubmit={handleBillingSubmit}
                  className="bg-[#131417] border border-[#22242A] rounded-[6px] p-5 space-y-4"
                >
                  <h2 className="text-[14px] font-semibold">
                    {user.customerType === 'REGULAR'
                      ? 'Submit Payment Clear Request'
                      : 'Submit Deposit Request'}
                  </h2>

                  {paymentMethods.length > 0 && (
                    <div>
                      <label className="block text-[12px] text-[#A1A1AA] mb-1">
                        Payment Option Used
                      </label>
                      <select
                        value={selectedPaymentMethodId}
                        onChange={(e) => setSelectedPaymentMethodId(e.target.value)}
                        className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] focus:outline-none focus:border-[#2563EB]"
                      >
                        {paymentMethods.map((pm) => (
                          <option key={pm.id} value={pm.id}>
                            {pm.name} — {pm.accountTitle} ({pm.accountNumber})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label className="block text-[12px] text-[#A1A1AA] mb-1">Amount (PKR)</label>
                    <input
                      type="number"
                      step="1"
                      min="1"
                      required
                      value={amountInput}
                      onChange={(e) => setAmountInput(e.target.value)}
                      placeholder={
                        user.customerType === 'REGULAR' && user.unpaidLedgerBalance > 0
                          ? String(Math.round(user.unpaidLedgerBalance / 100))
                          : 'e.g. 5000'
                      }
                      className="w-full h-9 px-3 text-[13px] font-mono tabular-nums bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>

                  <div>
                    <label className="block text-[12px] text-[#A1A1AA] mb-1.5">
                      Payment Screenshot (Required)
                    </label>
                    {screenshotUrl ? (
                      <div className="p-2.5 bg-[#0B0C0E] border border-[#22C55E]/40 rounded-[4px] flex items-center justify-between gap-3">
                        <button
                          type="button"
                          onClick={() => setZoomQr(screenshotUrl)}
                          className="flex items-center gap-2.5 text-left min-w-0"
                        >
                          <img
                            src={screenshotUrl}
                            alt="Uploaded receipt"
                            className="w-12 h-12 object-cover rounded-[3px] border border-[#22242A] shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="text-[12px] font-medium text-[#4ADE80]">Receipt uploaded</div>
                            <div className="text-[11px] text-[#71717A]">Click to preview</div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => setScreenshotUrl('')}
                          className="text-[11px] text-[#F87171] hover:underline shrink-0"
                        >
                          Remove
                        </button>
                      </div>
                    ) : (
                      <label className="flex flex-col items-center justify-center gap-1.5 py-5 px-3 border border-dashed border-[#2A2D35] hover:border-[#2563EB] rounded-[4px] bg-[#0B0C0E] cursor-pointer transition-colors text-center">
                        <Upload className={`w-4 h-4 ${uploadingScreenshot ? 'animate-pulse text-[#60A5FA]' : 'text-[#8E929E]'}`} />
                        <span className="text-[12px] text-[#E4E4E7]">
                          {uploadingScreenshot ? 'Uploading screenshot...' : 'Click to upload payment screenshot'}
                        </span>
                        <span className="text-[11px] text-[#71717A]">PNG, JPG, WebP or GIF (max 2.5 MB)</span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          disabled={uploadingScreenshot}
                          onChange={handleScreenshotUpload}
                          className="hidden"
                        />
                      </label>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={submittingBilling || uploadingScreenshot || !screenshotUrl}
                    className="w-full h-9 text-[13px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px]"
                  >
                    {submittingBilling
                      ? 'Submitting...'
                      : user.customerType === 'REGULAR'
                        ? 'Send Payment Clear Request'
                        : 'Send Deposit Request'}
                  </button>
                </form>
              </div>

              <div className="lg:col-span-7 space-y-4">
                <div className="bg-[#131417] border border-[#22242A] rounded-[6px] p-5">
                  <h2 className="text-[14px] font-semibold mb-3">Payment Details</h2>
                  {paymentMethods.length === 0 ? (
                    <p className="text-[13px] text-[#71717A]">
                      Payment accounts have not been posted yet. Message support on an order if you need details.
                    </p>
                  ) : (
                    <div className="divide-y divide-[#22242A]">
                      {paymentMethods.map((pm) => (
                        <div key={pm.id} className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-4">
                          <div className="space-y-0.5 min-w-0">
                            <div className="text-[13px] font-semibold text-[#FAFAFA]">{pm.name}</div>
                            <div className="text-[12px] text-[#A1A1AA]">{pm.accountTitle}</div>
                            <div className="flex items-center gap-2 pt-0.5">
                              <span className="text-[13px] font-mono text-[#E4E4E7] break-all">
                                {pm.accountNumber}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopy(pm.id, pm.accountNumber)}
                                className="text-[11px] text-[#60A5FA] hover:underline inline-flex items-center gap-1 shrink-0"
                              >
                                {copiedKey === pm.id ? (
                                  <>
                                    <Check className="w-3 h-3" /> Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" /> Copy
                                  </>
                                )}
                              </button>
                            </div>
                            {pm.instructions && (
                              <p className="text-[12px] text-[#71717A] pt-1">{pm.instructions}</p>
                            )}
                          </div>
                          {pm.qrImageUrl && (
                            <button
                              type="button"
                              onClick={() => setZoomQr(pm.qrImageUrl)}
                              className="shrink-0 w-16 h-16 bg-white rounded-[4px] p-1 border border-[#22242A]"
                              title="View QR code"
                            >
                              <img
                                src={pm.qrImageUrl}
                                alt={`${pm.name} QR`}
                                className="w-full h-full object-contain"
                              />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-x-auto">
                  <div className="px-5 py-3 border-b border-[#22242A]">
                    <h2 className="text-[14px] font-semibold">Recent Activity</h2>
                  </div>
                  <table className="w-full text-left border-collapse">
                    <tbody className="divide-y divide-[#22242A] text-[13px]">
                      {transactions.length === 0 ? (
                        <tr>
                          <td className="py-10 text-center text-[#71717A]">No payment history yet.</td>
                        </tr>
                      ) : (
                        transactions.map((tx) => (
                          <tr key={tx.id}>
                            <td className="py-2.5 px-5">
                              <div className="font-medium text-[#FAFAFA]">
                                {tx.type === 'PAYMENT_CLEAR'
                                  ? 'Payment Clear'
                                  : tx.type === 'DEPOSIT'
                                    ? 'Deposit'
                                    : tx.type === 'ORDER_DEBIT'
                                      ? 'Order Payment'
                                      : tx.type === 'REFUND'
                                        ? 'Refund'
                                        : 'Adjustment'}
                              </div>
                              {tx.paymentMethodName && (
                                <div className="text-[11px] text-[#A1A1AA]">{tx.paymentMethodName}</div>
                              )}
                              {tx.paymentRef && (
                                <div className="text-[11px] font-mono text-[#71717A]">{tx.paymentRef}</div>
                              )}
                              {tx.screenshotUrl && (
                                <button
                                  type="button"
                                  onClick={() => setZoomQr(tx.screenshotUrl!)}
                                  className="mt-1 inline-flex items-center gap-1 text-[11px] text-[#60A5FA] hover:underline"
                                >
                                  View receipt
                                </button>
                              )}
                            </td>
                            <td className="py-2.5 px-3">
                              <StatusTag
                                label={formatLabel(tx.status)}
                                tone={paymentStatusTone(tx.status)}
                              />
                            </td>
                            <td className="py-2.5 px-3 text-[12px] font-mono text-[#71717A] whitespace-nowrap">
                              {formatTimestamp(tx.createdAt)}
                            </td>
                            <td className="py-2.5 px-5 text-right font-mono tabular-nums font-medium">
                              {tx.type === 'ORDER_DEBIT' ? '-' : '+'}
                              {formatPkr(tx.amount)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ACCOUNT / PROFILE TAB */}
        {tab === 'account' && (
          <div className="max-w-[520px] space-y-5">
            <div>
              <h1 className="text-[20px] font-semibold tracking-tight">Profile &amp; Account</h1>
              <p className="text-[13px] text-[#71717A] mt-0.5">
                {user.displayName} · {user.contact} ·{' '}
                {user.customerType === 'REGULAR' ? 'Credit Account' : 'Prepaid Account'}
              </p>
            </div>

            {/* Quick Billing Shortcut (especially handy on mobile with 4-slot bottom nav) */}
            <div className="bg-[#131417] border border-[#22242A] rounded-[6px] p-4 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[12px] text-[#8E929E]">
                  {user.customerType === 'REGULAR' ? 'Available Credit' : 'Wallet Balance'}
                </div>
                <div className="text-[18px] font-mono tabular-nums font-semibold text-[#FAFAFA] mt-0.5">
                  {user.customerType === 'REGULAR'
                    ? formatPkr(availableCredit)
                    : formatPkr(user.walletBalance)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTab('billing')}
                className="h-10 px-4 text-[13px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] inline-flex items-center gap-2 shrink-0"
              >
                <CreditCard className="w-4 h-4" />
                {user.customerType === 'REGULAR' ? 'Payment Clear' : 'Deposit'}
              </button>
            </div>

            <form
              onSubmit={handlePasswordUpdate}
              className="bg-[#131417] border border-[#22242A] rounded-[6px] p-5 space-y-4"
            >
              <h2 className="text-[14px] font-semibold">Change Password</h2>
              <div>
                <label className="block text-[12px] text-[#A1A1AA] mb-1">Current Password</label>
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#A1A1AA] mb-1">New Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#A1A1AA] mb-1">Confirm New Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <button
                type="submit"
                disabled={savingPassword}
                className="h-9 px-4 text-[13px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px]"
              >
                {savingPassword ? 'Updating...' : 'Update Password'}
              </button>
            </form>
          </div>
        )}
      </main>

      <CustomerOrderModal
        open={Boolean(selectedPkg)}
        pkg={selectedPkg}
        user={user}
        paymentMethods={paymentMethods}
        manualNotices={manualNotices}
        etaByPackageId={etaByPackageId}
        checkoutFocusCart={checkoutFocusCart}
        cartUniqueIds={cartUniqueIds}
        totalCartOrders={totalCartOrders}
        availableCredit={availableCredit}
        copiedKey={copiedKey}
        onClose={() => setSelectedPkg(null)}
        onNotify={notify}
        onCopy={handleCopy}
        onZoomQr={(url) => setZoomQr(url)}
        onAddItemsToCart={addItemsToCart}
        onUploadReceipt={uploadReceiptFile}
        onOrderPlaced={handleCustomerOrderPlaced}
      />

      {/* ORDER CHAT / QR DRAWER */}
      {chatOrder && (
        <div className="fixed inset-0 z-50 bg-black/70 flex justify-end">
          <div className="w-full max-w-[440px] bg-[#131417] border-l border-[#22242A] h-full flex flex-col">
            <div className="p-4 border-b border-[#22242A] flex items-center justify-between">
              <div>
                <div className="text-[14px] font-semibold">Order {chatOrder.orderCode}</div>
                <div className="text-[12px] text-[#71717A]">
                  {chatOrder.packageName} · {formatLabel(chatOrder.orderStatus)}
                </div>
                {(() => {
                  const supUrl = buildWhatsAppSupportUrl(
                    import.meta.env.VITE_SUPPORT_WHATSAPP,
                    {
                      orderCode: chatOrder.orderCode,
                      status: chatOrder.orderStatus,
                      reason: 'ORDER_HELP',
                    }
                  );
                  return supUrl ? (
                    <a
                      href={supUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] text-[#4ADE80] hover:underline inline-block mt-0.5"
                    >
                      Need help? Contact WhatsApp support
                    </a>
                  ) : null;
                })()}
              </div>
              <button
                type="button"
                onClick={() => setChatOrder(null)}
                className="text-[#71717A] hover:text-[#FAFAFA]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {chatLoading ? (
                <p className="text-[12px] text-[#71717A] text-center py-8">Loading messages...</p>
              ) : chatMessages.length === 0 ? (
                <p className="text-[12px] text-[#71717A] text-center py-8">
                  No messages yet. Send a message below if you need help with this order.
                </p>
              ) : (
                chatMessages.map((m) => (
                  <div
                    key={m.id}
                    className={`p-3 rounded-[6px] border text-[13px] ${
                      m.senderRole === 'CUSTOMER'
                        ? 'bg-[#17223B] border-[#2563EB]/40 ml-8'
                        : m.senderRole === 'ADMIN'
                          ? 'bg-[#181A20] border-[#2E323C] mr-6'
                          : 'bg-[#1A1812] border-[#F59E0B]/30 text-[#FDE68A]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#71717A] mb-1">
                      <span>
                        {m.senderRole === 'CUSTOMER'
                          ? 'You'
                          : m.senderRole === 'ADMIN'
                            ? 'Support'
                            : 'Order Notice'}
                      </span>
                      <span className="font-mono tabular-nums">{formatTimestamp(m.createdAt)}</span>
                    </div>
                    <p className="whitespace-pre-wrap text-[#FAFAFA] leading-relaxed">{m.message}</p>
                    {m.requestedAmount !== null && m.requestedAmount > 0 && (
                      <div className="mt-2 pt-2 border-t border-[#2A2D35] text-[12px] font-mono tabular-nums text-[#FBBF24]">
                        Amount requested: {formatPkr(m.requestedAmount)}
                      </div>
                    )}
                    {m.qrImageUrl && (
                      <button
                        type="button"
                        onClick={() => setZoomQr(m.qrImageUrl)}
                        className="mt-2 block bg-white p-2 rounded-[4px] max-w-[200px]"
                      >
                        <img src={m.qrImageUrl} alt="QR Code" className="w-full h-auto object-contain" />
                        <span className="block text-[10px] text-[#52525B] mt-1">Click to enlarge</span>
                      </button>
                    )}
                  </div>
                ))
              )}
              <div ref={chatEndRef} />
            </div>

            <form onSubmit={handleSendChat} className="p-3 border-t border-[#22242A] flex gap-2">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Write a reply..."
                className="flex-1 h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] focus:outline-none focus:border-[#2563EB]"
              />
              <button
                type="submit"
                disabled={sendingChat || !chatInput.trim()}
                className="h-9 px-3 text-[13px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white rounded-[4px] inline-flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                Send
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ORDER RECEIPT MODAL (on-demand only) */}
      <CustomerReceiptModal
        open={receiptModalOpen}
        loading={receiptLoading}
        orderCode={receiptOrderCode}
        receipt={receiptPayload}
        errorMessage={receiptError}
        onClose={() => setReceiptModalOpen(false)}
      />

      {/* QR ZOOM OVERLAY */}
      {zoomQr && (
        <div
          className="fixed inset-0 z-[60] bg-black/85 flex items-center justify-center p-6"
          onClick={() => setZoomQr(null)}
        >
          <div className="bg-white p-4 rounded-[6px] max-w-[360px] w-full">
            <img src={zoomQr} alt="QR Code" className="w-full h-auto object-contain" />
          </div>
        </div>
      )}

      {/* MOBILE BOTTOM NAVIGATION */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 h-14 bg-[#0B0C0E]/95 backdrop-blur border-t border-[#22242A] grid grid-cols-4"
      >
        {(
          [
            { id: 'store' as StoreTab, label: 'Store', icon: Store, active: tab === 'store' },
            {
              id: 'cart' as StoreTab,
              label: 'Cart',
              icon: ShoppingCart,
              active: tab === 'cart',
              badge: totalCartOrders > 0 ? totalCartOrders : 0,
            },
            { id: 'orders' as StoreTab, label: 'Orders', icon: ClipboardList, active: tab === 'orders' },
            {
              id: 'account' as StoreTab,
              label: 'Profile',
              icon: User,
              active: tab === 'account' || tab === 'billing',
            },
          ]
        ).map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`relative h-full flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                item.active ? 'text-[#60A5FA]' : 'text-[#8E929E] hover:text-[#FAFAFA]'
              }`}
            >
              {item.active && (
                <span className="absolute top-0 inset-x-4 h-[2px] bg-[#2563EB] rounded-b-full" />
              )}
              <span className="relative inline-flex items-center justify-center">
                <Icon className="w-[18px] h-[18px]" />
                {item.badge && item.badge > 0 ? (
                  <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[#2563EB] text-white text-[10px] font-semibold font-mono tabular-nums flex items-center justify-center leading-none">
                    {item.badge > 99 ? '99+' : item.badge}
                  </span>
                ) : null}
              </span>
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
