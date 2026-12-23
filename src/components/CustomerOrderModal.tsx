import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Minus,
  Plus,
  ShoppingCart,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, ApiError, formatPkr } from '../lib/api';
import { getActiveNoticesForPack, getPausedNoticeForPack } from '../lib/noticeUtils';
import type {
  AdminPackage,
  CustomerOrder,
  CustomerPackage,
  CustomerSessionUser,
  PaymentMethodRecord,
  PublicManualNoticesResponse,
} from '../types/portal';
import { ManualNoticesBanner } from './ManualNoticesBanner';

export type OrderModalMode = 'customer' | 'admin-direct';

export interface CustomerOrderModalProps {
  open: boolean;
  mode?: OrderModalMode;
  pkg: CustomerPackage | AdminPackage | null;
  /** Optional list of packs for switching product directly inside admin-direct mode. */
  packages?: AdminPackage[];
  onClose: () => void;
  onNotify: (tone: 'success' | 'error', text: string) => void;

  // Customer-mode props
  user?: CustomerSessionUser;
  paymentMethods?: PaymentMethodRecord[];
  manualNotices?: PublicManualNoticesResponse | null;
  checkoutFocusCart?: boolean;
  cartUniqueIds?: string[];
  totalCartOrders?: number;
  availableCredit?: number;
  copiedKey?: string | null;
  onCopy?: (key: string, value: string) => void;
  onZoomQr?: (url: string) => void;
  onAddItemsToCart?: (
    items: Array<{ pkg: CustomerPackage; playerId: string; quantity: number }>
  ) => void;
  onUploadReceipt?: (
    e: ChangeEvent<HTMLInputElement>,
    onSuccess: (url: string) => void,
    setBusy: (busy: boolean) => void
  ) => void;
  onOrderPlaced?: (res: {
    order: CustomerOrder;
    orders?: CustomerOrder[];
    insufficientFallback?: boolean;
    shortfallCents?: number;
  }) => Promise<void> | void;

  // Admin-direct callback
  onAdminOrderPlaced?: (
    message: string,
    count: number,
    orders: Array<{ orderCode: string }>
  ) => Promise<void> | void;
}

function generateReqId(prefix = ''): string {
  const base =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return prefix ? `${prefix}_${base}` : base;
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

function isErrorLookupMessage(msg: string): boolean {
  return /\b(not found|invalid|unable|failed|error|unavailable|does not exist|wrong)\b/i.test(msg);
}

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

interface ConfirmPayload {
  pkg: CustomerPackage | AdminPackage;
  idsToSend: string[];
  isRedeem: boolean;
  quantity: number;
  totalOrders: number;
  unitPriceMinor: number;
  totalPkr: number;
  paymentLabel: string;
  isDirectTransfer: boolean;
  chosenMethod?: PaymentMethodRecord;
  adminSalePricePkr?: number;
  adminCustomerNote?: string;
  adminSkipWalletDeduction?: boolean;
}

export function CustomerOrderModal({
  open,
  mode = 'customer',
  pkg,
  packages = [],
  onClose,
  onNotify,
  user,
  paymentMethods = [],
  manualNotices = null,
  checkoutFocusCart = false,
  cartUniqueIds = [],
  totalCartOrders = 0,
  availableCredit = 0,
  copiedKey = null,
  onCopy,
  onZoomQr,
  onAddItemsToCart,
  onUploadReceipt,
  onOrderPlaced,
  onAdminOrderPlaced,
}: CustomerOrderModalProps) {
  const isAdminDirect = mode === 'admin-direct';

  const [adminSelectedPkgId, setAdminSelectedPkgId] = useState<string>('');
  const [adminSalePricePkr, setAdminSalePricePkr] = useState<string>('');
  const [adminCustomerNote, setAdminCustomerNote] = useState<string>('');
  const [adminSkipWalletDeduction, setAdminSkipWalletDeduction] = useState<boolean>(true);

  const [playerId, setPlayerId] = useState('');
  const [bulkPlayerIds, setBulkPlayerIds] = useState<string[]>(['']);
  const [bulkPasteText, setBulkPasteText] = useState('');
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [playerCheckNotes, setPlayerCheckNotes] = useState<Record<string, string>>({});
  const [playerCheckStatus, setPlayerCheckStatus] = useState<Record<string, 'ok' | 'error'>>({});
  const [checkingPlayerKey, setCheckingPlayerKey] = useState<string | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<'WALLET_BALANCE' | 'DIRECT_PAYMENT_VERIFY'>(
    'WALLET_BALANCE'
  );
  const [selectedPaymentMethodId, setSelectedPaymentMethodId] = useState('');
  const [directScreenshotUrl, setDirectScreenshotUrl] = useState('');
  const [uploadingDirectScreenshot, setUploadingDirectScreenshot] = useState(false);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [modalQty, setModalQty] = useState(1);
  const [confirmOrderPayload, setConfirmOrderPayload] = useState<ConfirmPayload | null>(null);

  const orderReqIdRef = useRef<string>(generateReqId(isAdminDirect ? 'dir' : ''));
  const submittingOrderRef = useRef(false);
  const checkingPlayerRef = useRef(false);

  const activePkg: CustomerPackage | AdminPackage | null = useMemo(() => {
    if (!isAdminDirect) return pkg;
    if (adminSelectedPkgId) {
      const fromList = packages.find((p) => p.id === adminSelectedPkgId);
      if (fromList) return fromList;
    }
    return pkg || packages[0] || null;
  }, [isAdminDirect, adminSelectedPkgId, packages, pkg]);

  // Reset modal form state whenever opened or target product changes from outside
  useEffect(() => {
    if (!open) return;
    const initialPkg = pkg || (isAdminDirect ? packages[0] || null : null);
    setAdminSelectedPkgId(initialPkg?.id || '');
    setAdminSalePricePkr(
      initialPkg ? String(Number((initialPkg.price / 100).toFixed(2))) : ''
    );
    setAdminCustomerNote('');
    setAdminSkipWalletDeduction(true);

    setModalQty(1);
    setPlayerId('');
    setBulkPlayerIds(['']);
    setBulkPasteText('');
    setShowBulkPaste(false);
    setPlayerCheckNotes({});
    setPlayerCheckStatus({});
    setCheckingPlayerKey(null);
    setDirectScreenshotUrl('');
    setUploadingDirectScreenshot(false);
    setConfirmOrderPayload(null);
    setSelectedPaymentMethodId((prev) =>
      prev && paymentMethods.some((m) => m.id === prev) ? prev : paymentMethods[0]?.id || ''
    );
    setPaymentMethod('WALLET_BALANCE');
    orderReqIdRef.current = generateReqId(isAdminDirect ? 'dir' : '');
    submittingOrderRef.current = false;
  }, [open, pkg?.id, isAdminDirect]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep adminSelectedPkgId synced if packages arrive asynchronously after modal opens
  useEffect(() => {
    if (!open || !isAdminDirect || adminSelectedPkgId || packages.length === 0) return;
    const first = pkg || packages[0];
    setAdminSelectedPkgId(first.id);
    setAdminSalePricePkr(String(Number((first.price / 100).toFixed(2))));
  }, [open, isAdminDirect, adminSelectedPkgId, packages, pkg]);

  const useBulkMode = Boolean(
    activePkg &&
      activePkg.requiresPlayerId !== false &&
      (Boolean(activePkg.allowBulkIds) || isAdminDirect)
  );

  const effectiveCheckoutIds = useMemo(() => {
    if (!activePkg) return [];
    if (activePkg.requiresPlayerId === false) return ['REDEEM_CODE'];
    if (!useBulkMode) {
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
  }, [activePkg, useBulkMode, playerId, bulkPlayerIds, bulkPasteText]);

  const activeUnitPriceMinor = useMemo(() => {
    if (!activePkg) return 0;
    if (isAdminDirect) {
      const custom = Number(adminSalePricePkr);
      if (Number.isFinite(custom) && custom > 0) {
        return Math.round(custom * 100);
      }
    }
    return activePkg.price;
  }, [activePkg, isAdminDirect, adminSalePricePkr]);

  const totalModalOrders = Math.max(1, effectiveCheckoutIds.length) * modalQty;
  const checkoutTotalPkr = activePkg ? activeUnitPriceMinor * totalModalOrders : 0;

  const adminEstProfitPkr = useMemo(() => {
    if (!isAdminDirect || !activePkg || !('convertedCostPkr' in activePkg)) return null;
    const cost = (activePkg as AdminPackage).convertedCostPkr;
    const customUnit = Number(adminSalePricePkr);
    if (typeof cost !== 'number' || !Number.isFinite(cost) || !Number.isFinite(customUnit) || customUnit <= 0) {
      return null;
    }
    return (customUnit - cost) * totalModalOrders;
  }, [isAdminDirect, activePkg, adminSalePricePkr, totalModalOrders]);

  const selectedPkgNotices = useMemo(
    () => (!isAdminDirect && activePkg ? getActiveNoticesForPack(manualNotices, activePkg.id) : []),
    [isAdminDirect, activePkg, manualNotices]
  );

  const selectedPkgPausedNotice = useMemo(
    () => (!isAdminDirect && activePkg ? getPausedNoticeForPack(manualNotices, activePkg.id) : null),
    [isAdminDirect, activePkg, manualNotices]
  );

  // Skip name check when more than 2 IDs are entered/added (+1 beyond 2) or for redeem code products
  const skipModalNameCheck = Boolean(
    !activePkg ||
      activePkg.requiresPlayerId === false ||
      (useBulkMode && (effectiveCheckoutIds.length > 2 || bulkPlayerIds.length > 2))
  );

  if (!open || !activePkg) return null;

  function handleAdminPackageChange(nextId: string) {
    setAdminSelectedPkgId(nextId);
    const nextPkg = packages.find((p) => p.id === nextId);
    if (nextPkg) {
      setAdminSalePricePkr(String(Number((nextPkg.price / 100).toFixed(2))));
    }
    setPlayerCheckNotes({});
    setPlayerCheckStatus({});
  }

  function handleAddModalToCart() {
    if (isAdminDirect || !activePkg || !onAddItemsToCart) return;
    if (selectedPkgPausedNotice) {
      onNotify('error', `${selectedPkgPausedNotice.title}: ${selectedPkgPausedNotice.message}`);
      return;
    }
    const isRedeem = activePkg.requiresPlayerId === false;
    const idsToAdd = isRedeem
      ? ['REDEEM_CODE']
      : useBulkMode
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
      onNotify(
        'error',
        'Enter at least one valid Player ID (minimum 3 characters) to add to cart.'
      );
      return;
    }

    const addedOrderCount = idsToAdd.length * modalQty;
    if (totalCartOrders + addedOrderCount > 100) {
      onNotify('error', 'Cart supports up to 100 total orders per checkout.');
      return;
    }

    onAddItemsToCart(
      idsToAdd.map((pid) => ({
        pkg: activePkg,
        playerId: pid,
        quantity: modalQty,
      }))
    );
    onClose();
    onNotify(
      'success',
      `Added ${addedOrderCount} order${addedOrderCount === 1 ? '' : 's'} (${activePkg.name} × ${modalQty}) to cart.`
    );
  }

  function applyBulkPasteList() {
    const parsed = parseBulkIds(bulkPasteText);
    if (parsed.length === 0) return;
    const existingClean = bulkPlayerIds.map((s) => s.trim()).filter(Boolean);
    const merged = Array.from(new Set([...existingClean, ...parsed])).slice(0, 100);
    setBulkPlayerIds(merged.length > 0 ? merged : ['']);
    setBulkPasteText('');
    onNotify('success', `Added ${merged.length} Player ID${merged.length === 1 ? '' : 's'} to list.`);
  }

  async function handleVerifyPlayer(rawId: string, key: string) {
    const clean = rawId.trim();
    if (!activePkg || clean.length < 3 || checkingPlayerRef.current || skipModalNameCheck) return;
    checkingPlayerRef.current = true;
    setCheckingPlayerKey(key);
    const endpoint = isAdminDirect
      ? '/api/v1/admin/validate-player'
      : '/api/v1/customer/validate-player';
    try {
      const res = await apiFetch<{ nickname?: string; message: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ packageId: activePkg.id, playerId: clean }),
      });
      const msg = res.nickname ? res.nickname : res.message;
      const isErr = !res.nickname && isErrorLookupMessage(msg);
      setPlayerCheckNotes((prev) => ({ ...prev, [key]: msg }));
      setPlayerCheckStatus((prev) => ({ ...prev, [key]: isErr ? 'error' : 'ok' }));
    } catch (err) {
      setPlayerCheckNotes((prev) => ({
        ...prev,
        [key]: err instanceof ApiError ? err.message : 'Unable to check player name right now.',
      }));
      setPlayerCheckStatus((prev) => ({ ...prev, [key]: 'error' }));
    } finally {
      setCheckingPlayerKey(null);
      checkingPlayerRef.current = false;
    }
  }

  function handlePlaceOrder(e: FormEvent) {
    e.preventDefault();
    if (submittingOrderRef.current || !activePkg) return;
    if (!isAdminDirect && selectedPkgPausedNotice) {
      onNotify('error', `${selectedPkgPausedNotice.title}: ${selectedPkgPausedNotice.message}`);
      return;
    }

    const isRedeem = activePkg.requiresPlayerId === false;
    const idsToSend = isRedeem
      ? ['REDEEM_CODE']
      : useBulkMode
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
      onNotify('error', 'Enter at least one valid Player ID (minimum 3 characters).');
      return;
    }
    if (idsToSend.length > 100) {
      onNotify('error', 'Maximum 100 Player IDs per bulk order.');
      return;
    }
    if (idsToSend.length * modalQty > 100) {
      onNotify('error', 'Maximum 100 total orders per checkout. Lower quantity or Player IDs.');
      return;
    }

    if (isAdminDirect) {
      const parsedSale = adminSalePricePkr.trim() ? Number(adminSalePricePkr) : undefined;
      if (parsedSale !== undefined && (!Number.isFinite(parsedSale) || parsedSale <= 0)) {
        onNotify('error', 'Enter a valid positive custom sale price (PKR).');
        return;
      }
      const unitMinor =
        parsedSale !== undefined ? Math.round(parsedSale * 100) : Math.round(activePkg.price);
      setConfirmOrderPayload({
        pkg: activePkg,
        idsToSend,
        isRedeem,
        quantity: modalQty,
        totalOrders: idsToSend.length * modalQty,
        unitPriceMinor: unitMinor,
        totalPkr: unitMinor * idsToSend.length * modalQty,
        paymentLabel: adminSkipWalletDeduction
          ? 'Admin Direct (Skip Wallet)'
          : 'Admin Direct',
        isDirectTransfer: false,
        adminSalePricePkr: parsedSale !== undefined ? Number(parsedSale.toFixed(2)) : undefined,
        adminCustomerNote: adminCustomerNote.trim() || undefined,
        adminSkipWalletDeduction,
      });
      return;
    }

    const isDirectTransfer =
      user?.customerType === 'NON_REGULAR' && paymentMethod === 'DIRECT_PAYMENT_VERIFY';
    if (isDirectTransfer && !directScreenshotUrl) {
      onNotify('error', 'Please upload your payment receipt screenshot before confirming.');
      return;
    }
    const chosenMethod = isDirectTransfer
      ? paymentMethods.find((m) => m.id === selectedPaymentMethodId) || paymentMethods[0]
      : undefined;

    const paymentLabel =
      user?.customerType === 'REGULAR'
        ? 'Credit Ledger'
        : isDirectTransfer
          ? chosenMethod
            ? `Direct Transfer (${chosenMethod.name})`
            : 'Direct Transfer'
          : 'Wallet Balance';

    setConfirmOrderPayload({
      pkg: activePkg,
      idsToSend,
      isRedeem,
      quantity: modalQty,
      totalOrders: idsToSend.length * modalQty,
      unitPriceMinor: activePkg.price,
      totalPkr: activePkg.price * idsToSend.length * modalQty,
      paymentLabel,
      isDirectTransfer,
      chosenMethod,
    });
  }

  async function executePlaceOrder() {
    if (submittingOrderRef.current || !confirmOrderPayload) return;
    const payload = confirmOrderPayload;

    submittingOrderRef.current = true;
    setSubmittingOrder(true);
    try {
      if (isAdminDirect) {
        const res = await apiFetch<{
          ok: boolean;
          count: number;
          orders: Array<{ orderCode: string }>;
        }>('/api/v1/admin/orders/direct', {
          method: 'POST',
          body: JSON.stringify({
            packageId: payload.pkg.id,
            playerId: payload.idsToSend.length === 1 ? payload.idsToSend[0] : '',
            playerIds: payload.idsToSend.length > 1 ? payload.idsToSend : undefined,
            quantity: payload.quantity,
            salePricePkr: payload.adminSalePricePkr,
            directCustomerNote: payload.adminCustomerNote || 'Direct Customer',
            skipWalletDeduction: payload.adminSkipWalletDeduction ?? true,
            clientRequestId: orderReqIdRef.current,
          }),
        });
        const count = res.count || res.orders?.length || 1;
        const codesPreview =
          res.orders && res.orders.length <= 4
            ? ` (${res.orders.map((o) => o.orderCode).join(', ')})`
            : '';
        const msg = `Placed ${count} direct order${count > 1 ? 's' : ''}${codesPreview}.`;
        setConfirmOrderPayload(null);
        orderReqIdRef.current = generateReqId('dir');
        onClose();
        if (onAdminOrderPlaced) {
          await onAdminOrderPlaced(msg, count, res.orders || []);
        } else {
          onNotify('success', msg);
        }
        return;
      }

      const res = await apiFetch<{
        order: CustomerOrder;
        orders?: CustomerOrder[];
        insufficientFallback?: boolean;
        shortfallCents?: number;
      }>('/api/v1/customer/orders', {
        method: 'POST',
        body: JSON.stringify({
          packageId: payload.pkg.id,
          playerId: payload.idsToSend.length === 1 ? payload.idsToSend[0] : undefined,
          playerIds: payload.idsToSend.length > 1 ? payload.idsToSend : undefined,
          quantity: payload.quantity,
          paymentMethod:
            user?.customerType === 'REGULAR' ? 'CREDIT_LEDGER' : paymentMethod,
          paymentMethodId:
            payload.isDirectTransfer && payload.chosenMethod
              ? payload.chosenMethod.id
              : undefined,
          paymentMethodName:
            payload.isDirectTransfer && payload.chosenMethod
              ? `${payload.chosenMethod.name} — ${payload.chosenMethod.accountTitle}`
              : undefined,
          screenshotUrl: payload.isDirectTransfer ? directScreenshotUrl : undefined,
          clientRequestId: orderReqIdRef.current,
        }),
      });
      setConfirmOrderPayload(null);
      setDirectScreenshotUrl('');
      orderReqIdRef.current = generateReqId();
      onClose();
      if (onOrderPlaced) {
        await onOrderPlaced(res);
      }
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to place order.');
    } finally {
      setSubmittingOrder(false);
      submittingOrderRef.current = false;
    }
  }

  return (
    <>
      {/* CHECKOUT MODAL — bottom sheet on mobile with sticky bottom action bar */}
      <div
        className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center sm:p-4"
        onClick={onClose}
      >
        <form
          onSubmit={handlePlaceOrder}
          onClick={(e) => e.stopPropagation()}
          className="w-full sm:max-w-[480px] max-h-[90dvh] flex flex-col bg-[#131417] border border-[#22242A] rounded-t-[12px] sm:rounded-[6px] overflow-hidden"
        >
          <div className="px-4 sm:px-5 pt-4 pb-3 border-b border-[#22242A] flex items-start justify-between gap-3 shrink-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-[16px] font-semibold text-[#FAFAFA] leading-snug truncate">
                  {dedupeProductLabel(activePkg.name)}
                </h3>
                {isAdminDirect && (
                  <span className="text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-[3px] bg-[#2563EB]/20 text-[#93C5FD] border border-[#2563EB]/35 shrink-0">
                    Admin Direct
                  </span>
                )}
              </div>
              {activePkg.subtitle && (
                <p className="text-[12px] text-[#A1A1AA] mt-0.5">{activePkg.subtitle}</p>
              )}
              <p className="text-[13px] text-[#71717A] mt-0.5">
                {activePkg.category} ·{' '}
                <span className="font-mono text-[#FAFAFA]">
                  {formatPkr(activeUnitPriceMinor)}
                </span>
                {totalModalOrders > 1 && (
                  <span className="ml-1 font-mono text-[#60A5FA]">
                    × {totalModalOrders} = {formatPkr(checkoutTotalPkr)}
                  </span>
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="w-8 h-8 rounded-[4px] flex items-center justify-center text-[#71717A] hover:text-[#FAFAFA] shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
            {/* Thin Admin-Direct Controls */}
            {isAdminDirect && (
              <div className="rounded-[5px] border border-[#2563EB]/30 bg-[#0B0E14] p-3 space-y-3">
                {packages.length > 0 && (
                  <div>
                    <label className="block text-[11.5px] text-[#A1A1AA] mb-1">
                      Product Pack
                    </label>
                    <select
                      value={activePkg.id}
                      onChange={(e) => handleAdminPackageChange(e.target.value)}
                      className="w-full h-9 px-2.5 text-[12.5px] bg-[#131417] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] focus:outline-none focus:border-[#2563EB]"
                    >
                      {packages.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} — {formatPkr(p.price)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11.5px] text-[#A1A1AA] mb-1">
                      Custom Sale Price (PKR)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="1"
                      value={adminSalePricePkr}
                      onChange={(e) => setAdminSalePricePkr(e.target.value)}
                      placeholder={(activePkg.price / 100).toFixed(0)}
                      className="w-full h-9 px-2.5 text-[12.5px] font-mono tabular-nums bg-[#131417] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11.5px] text-[#A1A1AA] mb-1">
                      Customer Note (optional)
                    </label>
                    <input
                      type="text"
                      maxLength={160}
                      value={adminCustomerNote}
                      onChange={(e) => setAdminCustomerNote(e.target.value)}
                      placeholder="e.g. Ali WhatsApp"
                      className="w-full h-9 px-2.5 text-[12.5px] bg-[#131417] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                </div>

                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={adminSkipWalletDeduction}
                    onChange={(e) => setAdminSkipWalletDeduction(e.target.checked)}
                    className="mt-0.5 w-4 h-4 accent-[#2563EB]"
                  />
                  <span className="text-[11.5px] leading-snug text-[#D4D6DC]">
                    Skip Wallet Deduction (Paid Externally)
                    {adminEstProfitPkr !== null && (
                      <span
                        className={`ml-2 font-mono ${
                          adminEstProfitPkr >= 0 ? 'text-[#4ADE80]' : 'text-[#FCA5A5]'
                        }`}
                      >
                        Est. profit: Rs. {adminEstProfitPkr.toFixed(0)}
                      </span>
                    )}
                  </span>
                </label>
              </div>
            )}

            {selectedPkgNotices.length > 0 && (
              <div className="space-y-2">
                <ManualNoticesBanner items={selectedPkgNotices} compact />
                {selectedPkgPausedNotice && (
                  <p className="text-[12px] font-medium text-[#FCA5A5]">
                    New orders for this pack are currently paused. Please check back later.
                  </p>
                )}
              </div>
            )}

            {activePkg.requiresPlayerId === false ? (
              <div className="px-3.5 py-3 rounded-[4px] border border-[#2563EB]/30 bg-[#2563EB]/10 text-[12px] text-[#BFDBFE]">
                No Player ID required. Once your order is completed, your redeem code will appear directly in your{' '}
                <span className="font-semibold text-white">Orders</span> tab with a Copy button.
              </div>
            ) : useBulkMode ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-[12px] text-[#A1A1AA]">
                    Player IDs ({effectiveCheckoutIds.length}/100)
                  </label>
                  <button
                    type="button"
                    disabled={bulkPlayerIds.length >= 100}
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
                          {activePkg.enableNameVerification !== false && !skipModalNameCheck && (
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
                          <p
                            className={`text-[11px] pl-1 rounded-[3px] ${
                              playerCheckStatus[key] === 'error'
                                ? 'text-[#FCA5A5] bg-[#261414]/65 border border-[#EF4444]/35 px-2 py-1 mt-1'
                                : 'text-[#4ADE80]'
                            }`}
                          >
                            {playerCheckNotes[key]}
                          </p>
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

                <div className="pt-1 border-t border-[#22242A] space-y-2">
                  <button
                    type="button"
                    onClick={() => setShowBulkPaste((v) => !v)}
                    className="w-full flex items-center justify-between text-[12px] text-[#A1A1AA] hover:text-[#FAFAFA] py-1"
                  >
                    <span>Paste bulk IDs (comma-separated)</span>
                    {showBulkPaste ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {showBulkPaste && (
                    <div className="space-y-1.5">
                      <textarea
                        rows={2}
                        value={bulkPasteText}
                        onChange={(e) => setBulkPasteText(e.target.value)}
                        placeholder="5123456789, 5987654321, 5112233445"
                        className="w-full p-2 text-[12px] font-mono bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
                      />
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={!bulkPasteText.trim()}
                          onClick={applyBulkPasteList}
                          className="h-8 px-3 text-[11.5px] font-medium text-[#60A5FA] border border-[#2563EB]/45 rounded-[4px] hover:bg-[#2563EB]/10 disabled:opacity-40"
                        >
                          Add to List
                        </button>
                      </div>
                    </div>
                  )}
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
                  {activePkg.enableNameVerification !== false && (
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
                  <p
                    className={`text-[12px] mt-1.5 rounded-[4px] ${
                      playerCheckStatus.single === 'error'
                        ? 'text-[#FCA5A5] bg-[#261414]/65 border border-[#EF4444]/35 px-2.5 py-1.5'
                        : 'text-[#4ADE80]'
                    }`}
                  >
                    {playerCheckNotes.single}
                  </p>
                )}
              </div>
            )}

            {!isAdminDirect && activePkg.requiresPlayerId !== false && cartUniqueIds.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-[#71717A]">From Cart:</span>
                {cartUniqueIds.map((pid) => (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => {
                      if (useBulkMode) {
                        setBulkPlayerIds((prev) => {
                          const cleaned = prev.map((s) => s.trim()).filter(Boolean);
                          if (cleaned.includes(pid)) return prev;
                          return [...cleaned, pid].slice(0, 100);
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
                  disabled={
                    modalQty >= 100 ||
                    Math.max(1, effectiveCheckoutIds.length) * (modalQty + 1) > 100
                  }
                  onClick={() => setModalQty((q) => Math.min(100, q + 1))}
                  aria-label="Increase quantity"
                  className="w-9 h-full flex items-center justify-center text-[#A1A1AA] hover:text-[#FAFAFA] disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {!isAdminDirect && !checkoutFocusCart && user?.customerType === 'NON_REGULAR' && (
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
                                      {active && (
                                        <span className="w-1.5 h-1.5 rounded-full bg-[#2563EB]" />
                                      )}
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
                                    {onCopy && (
                                      <button
                                        type="button"
                                        onClick={(ev) => {
                                          ev.stopPropagation();
                                          onCopy(`co_${pm.id}`, pm.accountNumber);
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
                                    )}
                                  </div>
                                  {pm.instructions && (
                                    <p className="pl-5 text-[11px] text-[#71717A] pt-0.5">
                                      {pm.instructions}
                                    </p>
                                  )}
                                </div>
                                {pm.qrImageUrl && onZoomQr && (
                                  <button
                                    type="button"
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      onZoomQr(pm.qrImageUrl);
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
                            onClick={() => onZoomQr?.(directScreenshotUrl)}
                            className="flex items-center gap-2.5 text-left min-w-0"
                          >
                            <img
                              src={directScreenshotUrl}
                              alt="Uploaded payment proof"
                              className="w-12 h-12 object-cover rounded-[3px] border border-[#22242A] shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="text-[12px] font-medium text-[#4ADE80]">
                                Receipt uploaded
                              </div>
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
                              uploadingDirectScreenshot
                                ? 'animate-pulse text-[#60A5FA]'
                                : 'text-[#8E929E]'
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
                          {onUploadReceipt && (
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp,image/gif"
                              disabled={uploadingDirectScreenshot}
                              onChange={(ev) =>
                                onUploadReceipt(
                                  ev,
                                  (url) => setDirectScreenshotUrl(url),
                                  setUploadingDirectScreenshot
                                )
                              }
                              className="hidden"
                            />
                          )}
                        </label>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {!isAdminDirect &&
              !checkoutFocusCart &&
              user?.customerType === 'REGULAR' &&
              availableCredit < checkoutTotalPkr && (
                <p className="text-[12px] text-[#FBBF24]">
                  This order is above your available credit ({formatPkr(availableCredit)}). It will be sent to our team for manual confirmation.
                </p>
              )}
          </div>

          {/* Sticky bottom action bar */}
          <div className="px-4 sm:px-5 py-3 border-t border-[#22242A] bg-[#0F1013] flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="h-11 sm:h-9 px-3 text-[13px] text-[#A1A1AA] border border-[#2A2D35] rounded-[4px] hover:text-[#FAFAFA]"
            >
              Cancel
            </button>
            {!isAdminDirect && onAddItemsToCart && (
              <button
                type="button"
                disabled={Boolean(selectedPkgPausedNotice)}
                onClick={handleAddModalToCart}
                className={`h-11 sm:h-9 px-3.5 text-[13px] font-medium rounded-[4px] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                  checkoutFocusCart
                    ? 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                    : 'border border-[#2563EB]/60 text-[#60A5FA] hover:bg-[#2563EB]/10'
                }`}
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                Add to Cart
              </button>
            )}
            {(isAdminDirect || !checkoutFocusCart) && (
              <button
                type="submit"
                disabled={
                  submittingOrder ||
                  (!isAdminDirect && Boolean(selectedPkgPausedNotice)) ||
                  (!isAdminDirect &&
                    user?.customerType === 'NON_REGULAR' &&
                    paymentMethod === 'DIRECT_PAYMENT_VERIFY' &&
                    (uploadingDirectScreenshot || !directScreenshotUrl))
                }
                className="h-11 sm:h-9 px-4 sm:px-5 text-[13px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-[4px] whitespace-nowrap flex-1 sm:flex-initial"
              >
                {!isAdminDirect && selectedPkgPausedNotice
                  ? 'Ordering Paused'
                  : submittingOrder
                    ? 'Placing...'
                    : totalModalOrders > 1
                      ? `Review (${totalModalOrders}) · ${formatPkr(checkoutTotalPkr)}`
                      : `Review Order · ${formatPkr(checkoutTotalPkr)}`}
              </button>
            )}
          </div>
        </form>
      </div>

      {/* FINAL ORDER CONFIRMATION POPUP */}
      {confirmOrderPayload && (
        <div className="fixed inset-0 z-[60] bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-[420px] bg-[#131417] border border-[#2A2D35] rounded-[6px] p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[16px] font-semibold text-[#FAFAFA]">
                  {isAdminDirect ? 'Confirm Direct Order' : 'Confirm Your Order'}
                </h3>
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
                    <span className="text-[#60A5FA] font-mono ml-1">
                      × {confirmOrderPayload.quantity}
                    </span>
                  )}
                </span>
              </div>

              <div className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                <span className="text-[#8E929E] shrink-0">
                  {confirmOrderPayload.isRedeem
                    ? 'Delivery'
                    : confirmOrderPayload.idsToSend.length > 1
                      ? `UIDs (${confirmOrderPayload.idsToSend.length})`
                      : 'Player UID'}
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
                      <div
                        className={`text-[11px] ${
                          playerCheckStatus.single === 'error' ? 'text-[#FCA5A5]' : 'text-[#4ADE80]'
                        }`}
                      >
                        {playerCheckNotes.single}
                      </div>
                    )}
                </div>
              </div>

              {isAdminDirect && confirmOrderPayload.adminCustomerNote && (
                <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <span className="text-[#8E929E]">Customer Note</span>
                  <span className="text-[#E4E4E7] truncate max-w-[220px]">
                    {confirmOrderPayload.adminCustomerNote}
                  </span>
                </div>
              )}

              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <span className="text-[#8E929E]">Payment</span>
                <span className="text-[#E4E4E7]">{confirmOrderPayload.paymentLabel}</span>
              </div>

              <div className="px-3.5 py-3 flex items-baseline justify-between gap-3 bg-[#16181D]">
                <span className="font-medium text-[#FAFAFA]">
                  Total Amount
                  {confirmOrderPayload.totalOrders > 1
                    ? ` (${confirmOrderPayload.totalOrders} orders)`
                    : ''}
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
    </>
  );
}
