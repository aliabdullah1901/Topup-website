import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Check,
  Copy,
  LogOut,
  MessageSquare,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShoppingBag,
  ShoppingCart,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, ApiError, formatPkr, formatTimestamp } from '../lib/api';
import type {
  CartItem,
  CustomerOrder,
  CustomerPackage,
  CustomerSessionUser,
  DynamicCategoryGroup,
  OrderMessage,
  PaymentMethodRecord,
  WalletTransaction,
} from '../types/portal';
import { CartView } from './CartView';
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

function ProductThumb({ item }: { item: CustomerPackage }) {
  const [imgFailed, setImgFailed] = useState(false);

  if (item.imageUrl && !imgFailed) {
    return (
      <div className="aspect-[16/10] w-full bg-[#0B0C0E] overflow-hidden border-b border-[#22242A]">
        <img
          src={item.imageUrl}
          alt={item.name}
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
        {item.name}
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
  const [loading, setLoading] = useState(true);

  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Checkout Modal State
  const [selectedPkg, setSelectedPkg] = useState<CustomerPackage | null>(null);
  const [playerId, setPlayerId] = useState('');
  const [bulkPlayerIds, setBulkPlayerIds] = useState<string[]>(['']);
  const [bulkPasteText, setBulkPasteText] = useState('');
  const [playerCheckNotes, setPlayerCheckNotes] = useState<Record<string, string>>({});
  const [checkingPlayerKey, setCheckingPlayerKey] = useState<string | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<'WALLET_BALANCE' | 'DIRECT_PAYMENT_VERIFY'>(
    'WALLET_BALANCE'
  );
  const [selectedPaymentMethodId, setSelectedPaymentMethodId] = useState('');
  const [directScreenshotUrl, setDirectScreenshotUrl] = useState('');
  const [uploadingDirectScreenshot, setUploadingDirectScreenshot] = useState(false);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const orderReqIdRef = useRef<string>(generateReqId());
  const submittingOrderRef = useRef(false);
  const checkingPlayerRef = useRef(false);
  const [checkoutFocusCart, setCheckoutFocusCart] = useState(false);
  const [modalQty, setModalQty] = useState(1);
  const [confirmOrderPayload, setConfirmOrderPayload] = useState<{
    pkg: CustomerPackage;
    idsToSend: string[];
    isRedeem: boolean;
    quantity: number;
    totalOrders: number;
    totalPkr: number;
    paymentLabel: string;
    isDirect: boolean;
    chosenMethod?: PaymentMethodRecord;
  } | null>(null);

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

  const notify = useCallback((tone: 'success' | 'error', text: string) => {
    setNotice({ tone, text });
    window.setTimeout(() => {
      setNotice((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const loadPortalData = useCallback(async () => {
    setLoading(true);
    try {
      const [pkgRes, ordRes, txRes, pmRes] = await Promise.all([
        apiFetch<{ categories: DynamicCategoryGroup[] }>('/api/v1/customer/packages'),
        apiFetch<{ orders: CustomerOrder[] }>('/api/v1/customer/orders'),
        apiFetch<{ transactions: WalletTransaction[] }>('/api/v1/customer/wallet/transactions'),
        apiFetch<{ paymentMethods: PaymentMethodRecord[] }>('/api/v1/customer/payment-methods'),
      ]);
      setCategoryGroups(pkgRes.categories || []);
      setOrders(ordRes.orders || []);
      setTransactions(txRes.transactions || []);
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

  // Gently auto-refresh orders while any order is still in progress
  const ordersSnapshotRef = useRef<string>('');
  useEffect(() => {
    const hasPending = orders.some(
      (o) =>
        o.orderStatus === 'PENDING_PAYMENT' ||
        o.orderStatus === 'QUEUED' ||
        o.orderStatus === 'MANUAL_PROCESSING'
    );
    ordersSnapshotRef.current = orders.map((o) => `${o.id}:${o.orderStatus}:${o.paymentStatus}`).join('|');
    if (!hasPending) return;

    const timer = window.setInterval(async () => {
      try {
        const res = await apiFetch<{ orders: CustomerOrder[] }>('/api/v1/customer/orders');
        const nextOrders = res.orders || [];
        const nextSnap = nextOrders.map((o) => `${o.id}:${o.orderStatus}:${o.paymentStatus}`).join('|');
        if (nextSnap !== ordersSnapshotRef.current) {
          setOrders(nextOrders);
          onRefreshSession().catch(() => {});
          apiFetch<{ transactions: WalletTransaction[] }>('/api/v1/customer/wallet/transactions')
            .then((txRes) => setTransactions(txRes.transactions || []))
            .catch(() => {});
        }
      } catch {
        // Silent retry on next interval
      }
    }, 8000);

    return () => window.clearInterval(timer);
  }, [orders, onRefreshSession]);

  const loadOrderChat = useCallback(
    async (orderId: string) => {
      setChatLoading(true);
      try {
        const res = await apiFetch<{ messages: OrderMessage[] }>(
          `/api/v1/customer/orders/${orderId}/messages`
        );
        setChatMessages(res.messages || []);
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
      setChatMessages((prev) => [...prev, res.message]);
      setChatInput('');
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
              quantity: Math.min(25, next[existingIdx].quantity + entry.quantity),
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
              quantity: Math.min(25, entry.quantity),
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
        item.id === itemId ? { ...item, quantity: Math.min(25, nextQty) } : item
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

  function parseBulkIds(text: string): string[] {
    return Array.from(
      new Set(
        text
          .split(/[\s,;]+/)
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
      )
    );
  }

  const effectiveCheckoutIds = useMemo(() => {
    if (!selectedPkg) return [];
    if (selectedPkg.requiresPlayerId === false) return ['REDEEM_CODE'];
    if (!selectedPkg.allowBulkIds) {
      const one = playerId.trim();
      return one ? [one] : [];
    }
    return Array.from(
      new Set(
        [
          ...bulkPlayerIds.map((s) => s.trim()),
          ...parseBulkIds(bulkPasteText),
        ].filter((s) => s.length >= 3)
      )
    );
  }, [selectedPkg, playerId, bulkPlayerIds, bulkPasteText]);

  const totalModalOrders = Math.max(1, effectiveCheckoutIds.length) * modalQty;
  const checkoutTotalPkr = selectedPkg ? selectedPkg.price * totalModalOrders : 0;
  // Skip name check when more than 2 IDs are entered/added (+1 beyond 2) or for redeem code products
  const skipModalNameCheck = Boolean(
    selectedPkg?.requiresPlayerId === false ||
      (selectedPkg?.allowBulkIds && (effectiveCheckoutIds.length > 2 || bulkPlayerIds.length > 2))
  );

  function openCheckout(pkg: CustomerPackage, focusCart = false) {
    setSelectedPkg(pkg);
    setCheckoutFocusCart(focusCart);
    setModalQty(1);
    setPlayerId('');
    setBulkPlayerIds(['']);
    setBulkPasteText('');
    setPlayerCheckNotes({});
    setCheckingPlayerKey(null);
    setDirectScreenshotUrl('');
    setUploadingDirectScreenshot(false);
    setConfirmOrderPayload(null);
    setSelectedPaymentMethodId((prev) =>
      prev && paymentMethods.some((m) => m.id === prev) ? prev : paymentMethods[0]?.id || ''
    );
    setPaymentMethod('WALLET_BALANCE');
    orderReqIdRef.current = generateReqId();
    submittingOrderRef.current = false;
  }

  function handleAddModalToCart() {
    if (!selectedPkg) return;
    const isRedeem = selectedPkg.requiresPlayerId === false;
    const idsToAdd = isRedeem
      ? ['REDEEM_CODE']
      : selectedPkg.allowBulkIds
        ? Array.from(
            new Set(
              [
                ...bulkPlayerIds.map((s) => s.trim()),
                ...parseBulkIds(bulkPasteText),
              ].filter((s) => s.length >= 3)
            )
          )
        : playerId.trim().length >= 3
          ? [playerId.trim()]
          : [];

    if (idsToAdd.length === 0) {
      notify('error', 'Enter at least one valid Player ID (minimum 3 characters) to add to cart.');
      return;
    }

    const addedOrderCount = idsToAdd.length * modalQty;
    if (totalCartOrders + addedOrderCount > 50) {
      notify('error', 'Cart supports up to 50 total orders per checkout.');
      return;
    }

    addItemsToCart(
      idsToAdd.map((pid) => ({
        pkg: selectedPkg,
        playerId: pid,
        quantity: modalQty,
      }))
    );
    setSelectedPkg(null);
    notify(
      'success',
      `Added ${addedOrderCount} order${addedOrderCount === 1 ? '' : 's'} (${selectedPkg.name} × ${modalQty}) to cart.`
    );
  }

  function applyBulkPasteList() {
    const parsed = parseBulkIds(bulkPasteText);
    if (parsed.length === 0) return;
    const existingClean = bulkPlayerIds.map((s) => s.trim()).filter(Boolean);
    const merged = Array.from(new Set([...existingClean, ...parsed])).slice(0, 25);
    setBulkPlayerIds(merged.length > 0 ? merged : ['']);
    setBulkPasteText('');
    notify('success', `Added ${merged.length} Player ID${merged.length === 1 ? '' : 's'} to list.`);
  }

  async function handleVerifyPlayer(rawId: string, key: string) {
    const clean = rawId.trim();
    if (!selectedPkg || clean.length < 3 || checkingPlayerRef.current || skipModalNameCheck) return;
    checkingPlayerRef.current = true;
    setCheckingPlayerKey(key);
    try {
      const res = await apiFetch<{ nickname?: string; message: string }>(
        '/api/v1/customer/validate-player',
        {
          method: 'POST',
          body: JSON.stringify({ packageId: selectedPkg.id, playerId: clean }),
        }
      );
      setPlayerCheckNotes((prev) => ({
        ...prev,
        [key]: res.nickname ? res.nickname : res.message,
      }));
    } catch (err) {
      setPlayerCheckNotes((prev) => ({
        ...prev,
        [key]: err instanceof ApiError ? err.message : 'Unable to check player name right now.',
      }));
    } finally {
      setCheckingPlayerKey(null);
      checkingPlayerRef.current = false;
    }
  }

  function handlePlaceOrder(e: FormEvent) {
    e.preventDefault();
    if (submittingOrderRef.current || !selectedPkg) return;

    const isRedeem = selectedPkg.requiresPlayerId === false;
    const idsToSend = isRedeem
      ? ['REDEEM_CODE']
      : selectedPkg.allowBulkIds
        ? Array.from(
            new Set(
              [
                ...bulkPlayerIds.map((s) => s.trim()),
                ...parseBulkIds(bulkPasteText),
              ].filter((s) => s.length >= 3)
            )
          )
        : playerId.trim().length >= 3
          ? [playerId.trim()]
          : [];

    if (idsToSend.length === 0) {
      notify('error', 'Enter at least one valid Player ID (minimum 3 characters).');
      return;
    }
    if (idsToSend.length > 25) {
      notify('error', 'Maximum 25 Player IDs per bulk order.');
      return;
    }

    if (idsToSend.length * modalQty > 50) {
      notify('error', 'Maximum 50 total orders per checkout. Lower quantity or Player IDs.');
      return;
    }

    const isDirect = user.customerType === 'NON_REGULAR' && paymentMethod === 'DIRECT_PAYMENT_VERIFY';
    if (isDirect && !directScreenshotUrl) {
      notify('error', 'Please upload your payment receipt screenshot before confirming.');
      return;
    }
    const chosenMethod = isDirect
      ? paymentMethods.find((m) => m.id === selectedPaymentMethodId) || paymentMethods[0]
      : undefined;

    const paymentLabel =
      user.customerType === 'REGULAR'
        ? 'Credit Ledger'
        : isDirect
          ? chosenMethod
            ? `Direct Transfer (${chosenMethod.name})`
            : 'Direct Transfer'
          : 'Wallet Balance';

    setConfirmOrderPayload({
      pkg: selectedPkg,
      idsToSend,
      isRedeem,
      quantity: modalQty,
      totalOrders: idsToSend.length * modalQty,
      totalPkr: selectedPkg.price * idsToSend.length * modalQty,
      paymentLabel,
      isDirect,
      chosenMethod,
    });
  }

  async function executePlaceOrder() {
    if (submittingOrderRef.current || !confirmOrderPayload) return;
    const { pkg, idsToSend, quantity, isDirect, chosenMethod } = confirmOrderPayload;

    submittingOrderRef.current = true;
    setSubmittingOrder(true);
    try {
      const res = await apiFetch<{
        order: CustomerOrder;
        orders?: CustomerOrder[];
        insufficientFallback?: boolean;
        shortfallCents?: number;
      }>('/api/v1/customer/orders', {
        method: 'POST',
        body: JSON.stringify({
          packageId: pkg.id,
          playerId: idsToSend.length === 1 ? idsToSend[0] : undefined,
          playerIds: idsToSend.length > 1 ? idsToSend : undefined,
          quantity,
          paymentMethod: user.customerType === 'REGULAR' ? 'CREDIT_LEDGER' : paymentMethod,
          paymentMethodId: isDirect && chosenMethod ? chosenMethod.id : undefined,
          paymentMethodName:
            isDirect && chosenMethod
              ? `${chosenMethod.name} — ${chosenMethod.accountTitle}`
              : undefined,
          screenshotUrl: isDirect ? directScreenshotUrl : undefined,
          clientRequestId: orderReqIdRef.current,
        }),
      });
      const count = res.orders?.length || 1;
      setConfirmOrderPayload(null);
      setSelectedPkg(null);
      setDirectScreenshotUrl('');
      orderReqIdRef.current = generateReqId();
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
    } catch (err) {
      notify('error', err instanceof ApiError ? err.message : 'Unable to place order.');
    } finally {
      setSubmittingOrder(false);
      submittingOrderRef.current = false;
    }
  }

  function uploadReceiptFile(
    e: ChangeEvent<HTMLInputElement>,
    onSuccess: (url: string) => void,
    setBusy: (busy: boolean) => void
  ) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      notify('error', 'Upload a PNG, JPG, WebP, or GIF screenshot.');
      return;
    }
    if (file.size > 2_500_000) {
      notify('error', 'Screenshot must be smaller than 2.5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result !== 'string') return;
      setBusy(true);
      try {
        const res = await apiFetch<{ url: string }>('/api/v1/customer/upload-screenshot', {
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
        setBusy(false);
      }
    };
    reader.readAsDataURL(file);
  }

  function handleScreenshotUpload(e: ChangeEvent<HTMLInputElement>) {
    uploadReceiptFile(e, setScreenshotUrl, setUploadingScreenshot);
  }

  function handleDirectScreenshotUpload(e: ChangeEvent<HTMLInputElement>) {
    uploadReceiptFile(e, setDirectScreenshotUrl, setUploadingDirectScreenshot);
  }

  async function handleBillingSubmit(e: FormEvent) {
    e.preventDefault();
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
      await loadPortalData();
      notify(
        'success',
        user.customerType === 'REGULAR'
          ? 'Payment clear request submitted for confirmation.'
          : 'Deposit request submitted for confirmation.'
      );
    } catch (err) {
      notify('error', err instanceof ApiError ? err.message : 'Submission failed.');
    } finally {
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
    <div className="min-h-screen bg-[#0B0C0E] text-[#FAFAFA] flex flex-col">
      {/* 3-zone top bar */}
      <header className="sticky top-0 z-30 h-14 bg-[#0B0C0E]/95 backdrop-blur border-b border-[#22242A]">
        <div className="max-w-[1200px] h-full mx-auto px-4 md:px-6 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => setTab('store')}
            className="text-[16px] font-semibold tracking-tight text-[#FAFAFA] whitespace-nowrap shrink-0"
          >
            Candy E Store
          </button>

          <nav className="flex items-center gap-1 md:gap-2 overflow-x-auto">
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

          <div className="flex items-center gap-4 shrink-0">
            <div className="hidden sm:block text-right">
              <div className="text-[11px] text-[#71717A] leading-tight">
                {user.customerType === 'REGULAR' ? 'Available Credit' : 'Balance'}
              </div>
              <div className="text-[13px] font-mono tabular-nums font-medium text-[#FAFAFA]">
                {user.customerType === 'REGULAR'
                  ? formatPkr(availableCredit)
                  : formatPkr(user.walletBalance)}
              </div>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="h-8 px-2.5 text-[12px] text-[#A1A1AA] hover:text-[#FAFAFA] border border-[#22242A] rounded-[4px] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </header>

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

      <main className="flex-1 max-w-[1200px] w-full mx-auto px-4 md:px-6 py-6">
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
                        {group.items.map((pkg) => (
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
                                      pkg.isAvailable ? 'text-[#4ADE80]' : 'text-[#F87171]'
                                    }`}
                                  >
                                    {pkg.isAvailable ? 'Available' : 'Out of stock'}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    disabled={!pkg.isAvailable}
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
                                    className="h-9 px-4 text-[13px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#22242A] disabled:text-[#52525B] text-white rounded-[4px] transition-colors whitespace-nowrap"
                                  >
                                    Buy Now
                                  </button>
                                </div>
                              </div>
                            </div>
                          </article>
                        ))}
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

            <div className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-x-auto">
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
                          <div className="font-medium">{ord.packageName}</div>
                          {ord.deliveryCodes.length > 0 && (
                            <div className="mt-1 space-y-1">
                              {ord.deliveryCodes.map((code, idx) => (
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
                          {ord.refundedUsd > 0 && (
                            <div className="text-[11px] text-[#FBBF24]">
                              Refunded {formatPkr(ord.refundedUsd)}
                            </div>
                          )}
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
                            label={formatLabel(ord.orderStatus)}
                            tone={orderStatusTone(ord.orderStatus)}
                          />
                        </td>
                        <td className="py-3 px-3 font-mono text-[12px] text-[#71717A] tabular-nums whitespace-nowrap">
                          {formatTimestamp(ord.createdAt)}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => openChat(ord)}
                            className="h-7 px-2.5 text-[12px] font-medium border border-[#2A2D35] hover:border-[#2563EB] text-[#E4E4E7] rounded-[4px] inline-flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            Messages
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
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

        {/* ACCOUNT TAB */}
        {tab === 'account' && (
          <div className="max-w-[520px] space-y-6">
            <div>
              <h1 className="text-[20px] font-semibold tracking-tight">Account Settings</h1>
              <p className="text-[13px] text-[#71717A] mt-0.5">
                {user.displayName} · {user.contact} ·{' '}
                {user.customerType === 'REGULAR' ? 'Credit Account' : 'Prepaid Account'}
              </p>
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

      {/* CHECKOUT MODAL */}
      {selectedPkg && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-[480px] max-h-[90vh] overflow-y-auto bg-[#131417] border border-[#22242A] rounded-[6px] p-5">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <h3 className="text-[16px] font-semibold">{selectedPkg.name}</h3>
                {selectedPkg.subtitle && (
                  <p className="text-[12px] text-[#A1A1AA] mt-0.5">{selectedPkg.subtitle}</p>
                )}
                <p className="text-[13px] text-[#71717A] mt-0.5">
                  {selectedPkg.category} ·{' '}
                  <span className="font-mono text-[#FAFAFA]">{formatPkr(selectedPkg.price)}</span>
                  {totalModalOrders > 1 && (
                    <span className="ml-1 font-mono text-[#60A5FA]">
                      × {totalModalOrders} = {formatPkr(checkoutTotalPkr)}
                    </span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPkg(null)}
                className="text-[#71717A] hover:text-[#FAFAFA]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handlePlaceOrder} className="space-y-4">
              {selectedPkg.requiresPlayerId === false ? (
                <div className="px-3.5 py-3 rounded-[4px] border border-[#2563EB]/30 bg-[#2563EB]/10 text-[12px] text-[#BFDBFE]">
                  No Player ID required. Once your order is completed, your redeem code will appear directly in your <span className="font-semibold text-white">Orders</span> tab with a Copy button.
                </div>
              ) : selectedPkg.allowBulkIds ? (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[12px] text-[#A1A1AA]">
                      Player IDs ({effectiveCheckoutIds.length}/25)
                    </label>
                    <button
                      type="button"
                      disabled={bulkPlayerIds.length >= 25}
                      onClick={() => setBulkPlayerIds((prev) => [...prev, ''])}
                      className="h-7 px-2.5 text-[11px] font-medium border border-[#2563EB]/50 text-[#60A5FA] hover:bg-[#2563EB]/10 rounded-[4px] inline-flex items-center gap-1 disabled:opacity-40"
                    >
                      <Plus className="w-3 h-3" />
                      Add ID
                    </button>
                  </div>

                  <div className="space-y-2 max-h-[180px] overflow-y-auto pr-0.5">
                    {bulkPlayerIds.map((val, idx) => {
                      const key = `bulk_${idx}`;
                      return (
                        <div key={key} className="space-y-0.5">
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              value={val}
                              onChange={(e) => {
                                const next = [...bulkPlayerIds];
                                next[idx] = e.target.value;
                                setBulkPlayerIds(next);
                                setPlayerCheckNotes((prev) => {
                                  if (!prev[key]) return prev;
                                  const copy = { ...prev };
                                  delete copy[key];
                                  return copy;
                                });
                              }}
                              placeholder={`Player ID #${idx + 1}`}
                              className="flex-1 h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] focus:outline-none focus:border-[#2563EB]"
                            />
                            {selectedPkg.enableNameVerification !== false && !skipModalNameCheck && (
                              <button
                                type="button"
                                disabled={checkingPlayerKey !== null || val.trim().length < 3}
                                onClick={() => handleVerifyPlayer(val, key)}
                                className="h-9 px-2.5 text-[11px] font-medium border border-[#2A2D35] hover:border-[#2563EB] text-[#E4E4E7] disabled:opacity-40 rounded-[4px] whitespace-nowrap"
                              >
                                {checkingPlayerKey === key ? '...' : 'Check'}
                              </button>
                            )}
                            {bulkPlayerIds.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setBulkPlayerIds((prev) => prev.filter((_, i) => i !== idx))
                                }
                                aria-label="Remove ID"
                                className="h-9 w-8 flex items-center justify-center border border-[#2A2D35] hover:border-[#EF4444]/50 text-[#71717A] hover:text-[#F87171] rounded-[4px]"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                          {playerCheckNotes[key] && !skipModalNameCheck && (
                            <p className="text-[11px] text-[#4ADE80] pl-1">{playerCheckNotes[key]}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {skipModalNameCheck && (
                    <p className="text-[11px] text-[#8E929E]">
                      Player name check is skipped when more than 2 Player IDs are added. Double-check each ID before confirming.
                    </p>
                  )}

                  <div className="pt-1 border-t border-[#22242A] space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[11px] text-[#8E929E]">
                        Or paste comma-separated IDs
                      </label>
                      <button
                        type="button"
                        disabled={!bulkPasteText.trim()}
                        onClick={applyBulkPasteList}
                        className="text-[11px] text-[#60A5FA] hover:underline disabled:opacity-40"
                      >
                        Add to List
                      </button>
                    </div>
                    <textarea
                      rows={2}
                      value={bulkPasteText}
                      onChange={(e) => setBulkPasteText(e.target.value)}
                      placeholder="5123456789, 5987654321, 5112233445"
                      className="w-full p-2 text-[12px] font-mono bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-[12px] text-[#A1A1AA] mb-1">Player ID</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      required
                      minLength={3}
                      value={playerId}
                      onChange={(e) => {
                        setPlayerId(e.target.value);
                        setPlayerCheckNotes((prev) => {
                          if (!prev.single) return prev;
                          const copy = { ...prev };
                          delete copy.single;
                          return copy;
                        });
                      }}
                      placeholder="Enter your numeric Player ID"
                      className="flex-1 h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] focus:outline-none focus:border-[#2563EB]"
                    />
                    {selectedPkg.enableNameVerification !== false && (
                      <button
                        type="button"
                        disabled={checkingPlayerKey !== null || playerId.trim().length < 3}
                        onClick={() => handleVerifyPlayer(playerId, 'single')}
                        className="h-9 px-3 text-[12px] font-medium border border-[#2A2D35] hover:border-[#2563EB] text-[#E4E4E7] disabled:opacity-40 rounded-[4px] whitespace-nowrap"
                      >
                        {checkingPlayerKey === 'single' ? 'Checking...' : 'Check'}
                      </button>
                    )}
                  </div>
                  {playerCheckNotes.single && (
                    <p className="text-[12px] text-[#4ADE80] mt-1">{playerCheckNotes.single}</p>
                  )}
                </div>
              )}

              {selectedPkg.requiresPlayerId !== false && cartUniqueIds.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-[#71717A]">From Cart:</span>
                  {cartUniqueIds.map((pid) => (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => {
                        if (selectedPkg.allowBulkIds) {
                          setBulkPlayerIds((prev) => {
                            const cleaned = prev.map((s) => s.trim()).filter(Boolean);
                            if (cleaned.includes(pid)) return prev;
                            return [...cleaned, pid].slice(0, 25);
                          });
                        } else {
                          setPlayerId(pid);
                        }
                      }}
                      className="font-mono px-2 py-0.5 rounded-[3px] border border-[#2A2D35] hover:border-[#2563EB] text-[#A1A1AA] hover:text-[#FAFAFA]"
                    >
                      {pid}
                    </button>
                  ))}
                </div>
              )}

              {/* Quantity selector (same stepper style as cart) */}
              <div className="flex items-center justify-between gap-3 pt-1">
                <div>
                  <label className="block text-[12px] text-[#A1A1AA]">Quantity</label>
                  <div className="text-[11px] text-[#71717A] font-mono tabular-nums">
                    {effectiveCheckoutIds.length > 1
                      ? `${modalQty} per Player ID (${totalModalOrders} total orders)`
                      : `${modalQty} ${modalQty === 1 ? 'pack' : 'packs'} · ${formatPkr(checkoutTotalPkr)}`}
                  </div>
                </div>
                <div className="flex items-center h-9 bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px]">
                  <button
                    type="button"
                    disabled={modalQty <= 1}
                    onClick={() => setModalQty((q) => Math.max(1, q - 1))}
                    aria-label="Decrease quantity"
                    className="w-9 h-full flex items-center justify-center text-[#A1A1AA] hover:text-[#FAFAFA] disabled:opacity-40"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="w-9 text-center text-[13px] font-mono tabular-nums text-[#FAFAFA]">
                    {modalQty}
                  </span>
                  <button
                    type="button"
                    disabled={modalQty >= 25 || Math.max(1, effectiveCheckoutIds.length) * (modalQty + 1) > 50}
                    onClick={() => setModalQty((q) => Math.min(25, q + 1))}
                    aria-label="Increase quantity"
                    className="w-9 h-full flex items-center justify-center text-[#A1A1AA] hover:text-[#FAFAFA] disabled:opacity-40"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {!checkoutFocusCart && user.customerType === 'NON_REGULAR' && (
                <div className="space-y-2">
                  <label className="block text-[12px] text-[#A1A1AA]">Payment Option</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setPaymentMethod('WALLET_BALANCE')}
                      className={`h-9 text-[12px] font-medium rounded-[4px] border ${
                        paymentMethod === 'WALLET_BALANCE'
                          ? 'border-[#2563EB] bg-[#2563EB]/15 text-[#FAFAFA]'
                          : 'border-[#2A2D35] text-[#A1A1AA]'
                      }`}
                    >
                      Wallet ({formatPkr(user.walletBalance)})
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaymentMethod('DIRECT_PAYMENT_VERIFY')}
                      className={`h-9 text-[12px] font-medium rounded-[4px] border ${
                        paymentMethod === 'DIRECT_PAYMENT_VERIFY'
                          ? 'border-[#2563EB] bg-[#2563EB]/15 text-[#FAFAFA]'
                          : 'border-[#2A2D35] text-[#A1A1AA]'
                      }`}
                    >
                      Direct Transfer
                    </button>
                  </div>

                  {paymentMethod === 'WALLET_BALANCE' && user.walletBalance < checkoutTotalPkr && (
                    <p className="text-[12px] text-[#FBBF24]">
                      Your wallet balance is lower than {formatPkr(checkoutTotalPkr)}. You can still place this order and our team will message you with payment options.
                    </p>
                  )}

                  {paymentMethod === 'DIRECT_PAYMENT_VERIFY' && (
                    <div className="space-y-3 pt-1">
                      <div>
                        <div className="text-[12px] text-[#A1A1AA] mb-1.5">
                          Select Payment Option
                        </div>
                        {paymentMethods.length === 0 ? (
                          <div className="text-[12px] text-[#71717A] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] p-3">
                            No payment accounts have been posted yet. Message support on an order for details.
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {paymentMethods.map((pm) => {
                              const active = selectedPaymentMethodId === pm.id;
                              return (
                                <div
                                  key={pm.id}
                                  onClick={() => setSelectedPaymentMethodId(pm.id)}
                                  className={`cursor-pointer bg-[#0B0C0E] border rounded-[4px] p-2.5 flex items-start justify-between gap-3 transition-colors ${
                                    active
                                      ? 'border-[#2563EB] bg-[#2563EB]/10'
                                      : 'border-[#22242A] hover:border-[#323640]'
                                  }`}
                                >
                                  <div className="min-w-0 space-y-0.5">
                                    <div className="flex items-center gap-2">
                                      <span
                                        className={`w-3.5 h-3.5 rounded-full border shrink-0 flex items-center justify-center ${
                                          active ? 'border-[#2563EB]' : 'border-[#52525B]'
                                        }`}
                                      >
                                        {active && <span className="w-1.5 h-1.5 rounded-full bg-[#2563EB]" />}
                                      </span>
                                      <span className="text-[13px] font-semibold text-[#FAFAFA] truncate">
                                        {pm.name}
                                      </span>
                                    </div>
                                    <div className="pl-5 text-[12px] text-[#A1A1AA] truncate">
                                      {pm.accountTitle}
                                    </div>
                                    <div className="pl-5 flex items-center gap-2 pt-0.5">
                                      <span className="text-[12px] font-mono text-[#E4E4E7] break-all">
                                        {pm.accountNumber}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={(ev) => {
                                          ev.stopPropagation();
                                          handleCopy(`co_${pm.id}`, pm.accountNumber);
                                        }}
                                        className="text-[11px] text-[#60A5FA] hover:underline inline-flex items-center gap-1 shrink-0"
                                      >
                                        {copiedKey === `co_${pm.id}` ? (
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
                                      <p className="pl-5 text-[11px] text-[#71717A] pt-0.5">
                                        {pm.instructions}
                                      </p>
                                    )}
                                  </div>
                                  {pm.qrImageUrl && (
                                    <button
                                      type="button"
                                      onClick={(ev) => {
                                        ev.stopPropagation();
                                        setZoomQr(pm.qrImageUrl);
                                      }}
                                      className="shrink-0 w-12 h-12 bg-white rounded-[4px] p-1 border border-[#22242A]"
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
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div>
                        <label className="block text-[12px] text-[#A1A1AA] mb-1.5">
                          Payment Screenshot (Required)
                        </label>
                        {directScreenshotUrl ? (
                          <div className="p-2.5 bg-[#0B0C0E] border border-[#22C55E]/40 rounded-[4px] flex items-center justify-between gap-3">
                            <button
                              type="button"
                              onClick={() => setZoomQr(directScreenshotUrl)}
                              className="flex items-center gap-2.5 text-left min-w-0"
                            >
                              <img
                                src={directScreenshotUrl}
                                alt="Uploaded payment proof"
                                className="w-12 h-12 object-cover rounded-[3px] border border-[#22242A] shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="text-[12px] font-medium text-[#4ADE80]">Receipt uploaded</div>
                                <div className="text-[11px] text-[#71717A]">Click to preview</div>
                              </div>
                            </button>
                            <button
                              type="button"
                              onClick={() => setDirectScreenshotUrl('')}
                              className="text-[11px] text-[#F87171] hover:underline shrink-0"
                            >
                              Remove
                            </button>
                          </div>
                        ) : (
                          <label className="flex flex-col items-center justify-center gap-1.5 py-4 px-3 border border-dashed border-[#2A2D35] hover:border-[#2563EB] rounded-[4px] bg-[#0B0C0E] cursor-pointer transition-colors text-center">
                            <Upload
                              className={`w-4 h-4 ${
                                uploadingDirectScreenshot ? 'animate-pulse text-[#60A5FA]' : 'text-[#8E929E]'
                              }`}
                            />
                            <span className="text-[12px] text-[#E4E4E7]">
                              {uploadingDirectScreenshot
                                ? 'Uploading screenshot...'
                                : 'Click to upload payment screenshot'}
                            </span>
                            <span className="text-[11px] text-[#71717A]">
                              PNG, JPG, WebP or GIF (max 2.5 MB)
                            </span>
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp,image/gif"
                              disabled={uploadingDirectScreenshot}
                              onChange={handleDirectScreenshotUpload}
                              className="hidden"
                            />
                          </label>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {!checkoutFocusCart && user.customerType === 'REGULAR' && availableCredit < checkoutTotalPkr && (
                <p className="text-[12px] text-[#FBBF24]">
                  This order is above your available credit ({formatPkr(availableCredit)}). It will be sent to our team for manual confirmation.
                </p>
              )}

              <div className="pt-2 flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedPkg(null)}
                  className="h-9 px-3 text-[13px] text-[#A1A1AA] border border-[#2A2D35] rounded-[4px]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleAddModalToCart}
                  className={`h-9 px-3.5 text-[13px] font-medium rounded-[4px] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    checkoutFocusCart
                      ? 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                      : 'border border-[#2563EB]/60 text-[#60A5FA] hover:bg-[#2563EB]/10'
                  }`}
                >
                  <ShoppingCart className="w-3.5 h-3.5" />
                  Add to Cart
                </button>
                {!checkoutFocusCart && (
                  <button
                    type="submit"
                    disabled={
                      submittingOrder ||
                      (user.customerType === 'NON_REGULAR' &&
                        paymentMethod === 'DIRECT_PAYMENT_VERIFY' &&
                        (uploadingDirectScreenshot || !directScreenshotUrl))
                    }
                    className="h-9 px-5 text-[13px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px] whitespace-nowrap"
                  >
                    {submittingOrder
                      ? 'Placing...'
                      : totalModalOrders > 1
                        ? `Review ${totalModalOrders} Orders · ${formatPkr(checkoutTotalPkr)}`
                        : `Review Order · ${formatPkr(checkoutTotalPkr)}`}
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* FINAL ORDER CONFIRMATION POPUP */}
      {confirmOrderPayload && (
        <div className="fixed inset-0 z-[60] bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-[420px] bg-[#131417] border border-[#2A2D35] rounded-[6px] p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[16px] font-semibold text-[#FAFAFA]">Confirm Your Order</h3>
                <p className="text-[12px] text-[#71717A] mt-0.5">
                  Please check the UC / package, UID, and amount before placing your order.
                </p>
              </div>
              <button
                type="button"
                disabled={submittingOrder}
                onClick={() => setConfirmOrderPayload(null)}
                className="text-[#71717A] hover:text-[#FAFAFA] disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[4px] divide-y divide-[#22242A] text-[13px]">
              <div className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                <span className="text-[#8E929E] shrink-0">UC / Package</span>
                <span className="font-semibold text-[#FAFAFA] text-right">
                  {confirmOrderPayload.pkg.name}
                  {confirmOrderPayload.quantity > 1 && (
                    <span className="text-[#60A5FA] font-mono ml-1">× {confirmOrderPayload.quantity}</span>
                  )}
                </span>
              </div>

              <div className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                <span className="text-[#8E929E] shrink-0">
                  {confirmOrderPayload.isRedeem ? 'Delivery' : confirmOrderPayload.idsToSend.length > 1 ? `UIDs (${confirmOrderPayload.idsToSend.length})` : 'Player UID'}
                </span>
                <div className="text-right max-h-[120px] overflow-y-auto space-y-0.5">
                  {confirmOrderPayload.isRedeem ? (
                    <span className="text-[#60A5FA] font-medium">Redeem Code (No UID)</span>
                  ) : (
                    confirmOrderPayload.idsToSend.map((uid) => (
                      <div key={uid} className="font-mono font-semibold text-[#FAFAFA]">
                        {uid}
                      </div>
                    ))
                  )}
                  {!confirmOrderPayload.isRedeem &&
                    confirmOrderPayload.idsToSend.length === 1 &&
                    playerCheckNotes.single && (
                      <div className="text-[11px] text-[#4ADE80]">{playerCheckNotes.single}</div>
                    )}
                </div>
              </div>

              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <span className="text-[#8E929E]">Payment</span>
                <span className="text-[#E4E4E7]">{confirmOrderPayload.paymentLabel}</span>
              </div>

              <div className="px-3.5 py-3 flex items-baseline justify-between gap-3 bg-[#16181D]">
                <span className="font-medium text-[#FAFAFA]">
                  Total Amount{confirmOrderPayload.totalOrders > 1 ? ` (${confirmOrderPayload.totalOrders} orders)` : ''}
                </span>
                <span className="text-[18px] font-semibold font-mono tabular-nums text-[#4ADE80]">
                  {formatPkr(confirmOrderPayload.totalPkr)}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submittingOrder}
                onClick={() => setConfirmOrderPayload(null)}
                className="h-9 px-3.5 text-[13px] text-[#A1A1AA] border border-[#2A2D35] hover:border-[#3A3E4A] rounded-[4px] disabled:opacity-40"
              >
                Back / Edit
              </button>
              <button
                type="button"
                disabled={submittingOrder}
                onClick={executePlaceOrder}
                className="h-9 px-4 text-[13px] font-medium bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-50 text-white rounded-[4px]"
              >
                {submittingOrder ? 'Placing Order...' : 'Confirm & Place Order'}
              </button>
            </div>
          </div>
        </div>
      )}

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
    </div>
  );
}
