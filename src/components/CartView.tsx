import { useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Check,
  Copy,
  Minus,
  Plus,
  ShoppingCart,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, ApiError, formatPkr } from '../lib/api';
import { getPausedNoticeForPack } from '../lib/noticeUtils';
import type {
  CartItem,
  CustomerOrder,
  CustomerSessionUser,
  PaymentMethodRecord,
  PublicManualNoticesResponse,
} from '../types/portal';

interface CartViewProps {
  user: CustomerSessionUser;
  cart: CartItem[];
  paymentMethods: PaymentMethodRecord[];
  manualNotices?: PublicManualNoticesResponse | null;
  onUpdateQty: (itemId: string, nextQty: number) => void;
  onRemoveItem: (itemId: string) => void;
  onRemovePlayerIdGroup: (playerId: string) => void;
  onClearCart: () => void;
  onUpdatePlayerNickname: (playerId: string, nickname: string) => void;
  onOrderSuccess: (orders: CustomerOrder[], insufficientFallback: boolean) => Promise<void>;
  onUploadReceipt: (
    e: ChangeEvent<HTMLInputElement>,
    onSuccess: (url: string) => void,
    setBusy: (busy: boolean) => void
  ) => void;
  onCopy: (key: string, value: string) => void;
  copiedKey: string | null;
  onZoomImage: (url: string) => void;
  onNotify: (tone: 'success' | 'error', text: string) => void;
  onGoToStore: () => void;
}

function generateReqId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `cart_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function CartView({
  user,
  cart,
  paymentMethods,
  manualNotices,
  onUpdateQty,
  onRemoveItem,
  onRemovePlayerIdGroup,
  onClearCart,
  onUpdatePlayerNickname,
  onOrderSuccess,
  onUploadReceipt,
  onCopy,
  copiedKey,
  onZoomImage,
  onNotify,
  onGoToStore,
}: CartViewProps) {
  // View mode
  const [viewMode, setViewMode] = useState<'GROUPED' | 'LIST'>('GROUPED');

  // Name check state (only allowed when unique IDs in cart <= 2)
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [checkNotes, setCheckNotes] = useState<Record<string, { text: string; ok: boolean }>>({});

  // Checkout state
  const [paymentMethod, setPaymentMethod] = useState<'WALLET_BALANCE' | 'DIRECT_PAYMENT_VERIFY'>(
    'WALLET_BALANCE'
  );
  const [selectedPaymentMethodId, setSelectedPaymentMethodId] = useState<string>(
    paymentMethods[0]?.id || ''
  );
  const [directScreenshotUrl, setDirectScreenshotUrl] = useState('');
  const [uploadingScreenshot, setUploadingScreenshot] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const reqIdRef = useRef<string>(generateReqId());
  const submittingRef = useRef(false);

  const groupedByPlayer = useMemo(() => {
    const map = new Map<string, CartItem[]>();
    for (const item of cart) {
      const list = map.get(item.playerId) || [];
      list.push(item);
      map.set(item.playerId, list);
    }
    return Array.from(map.entries()).map(([playerId, items]) => ({
      playerId,
      items,
      totalQty: items.reduce((sum, i) => sum + i.quantity, 0),
      subtotal: items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0),
      nickname: items.find((i) => i.playerNickname)?.playerNickname || null,
      isRedeemGroup: playerId === 'REDEEM_CODE',
      canVerify: playerId !== 'REDEEM_CODE' && items.some((i) => i.enableNameVerification !== false && i.requiresPlayerId !== false),
    }));
  }, [cart]);

  const uniquePlayerIds = useMemo(
    () => groupedByPlayer.map((g) => g.playerId).filter((id) => id !== 'REDEEM_CODE'),
    [groupedByPlayer]
  );
  const totalOrdersCount = useMemo(
    () => cart.reduce((sum, item) => sum + item.quantity, 0),
    [cart]
  );
  const cartTotalPkr = useMemo(
    () => cart.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0),
    [cart]
  );
  const skipNameCheck = uniquePlayerIds.length > 2;
  const availableCredit = Math.max(0, user.creditLimit - user.unpaidLedgerBalance);

  const pausedCartNotices = useMemo(() => {
    const map = new Map<string, { title: string; message: string; packageName: string }>();
    for (const item of cart) {
      if (map.has(item.packageId)) continue;
      const paused = getPausedNoticeForPack(manualNotices, item.packageId);
      if (paused) {
        map.set(item.packageId, {
          title: paused.title,
          message: paused.message,
          packageName: item.packageName,
        });
      }
    }
    return map;
  }, [cart, manualNotices]);
  const hasPausedCartItems = pausedCartNotices.size > 0;

  async function handleVerifyGroup(playerId: string, samplePkgId: string) {
    if (skipNameCheck || checkingId) return;
    setCheckingId(playerId);
    try {
      const res = await apiFetch<{ nickname?: string; message: string }>(
        '/api/v1/customer/validate-player',
        {
          method: 'POST',
          body: JSON.stringify({ packageId: samplePkgId, playerId }),
        }
      );
      if (res.nickname) {
        onUpdatePlayerNickname(playerId, res.nickname);
        setCheckNotes((prev) => ({
          ...prev,
          [playerId]: { text: res.nickname!, ok: true },
        }));
      } else {
        setCheckNotes((prev) => ({
          ...prev,
          [playerId]: { text: res.message || 'Checked', ok: true },
        }));
      }
    } catch (err) {
      setCheckNotes((prev) => ({
        ...prev,
        [playerId]: {
          text: err instanceof ApiError ? err.message : 'Unable to check player name right now.',
          ok: false,
        },
      }));
    } finally {
      setCheckingId(null);
    }
  }

  function handleCheckoutCart(e: FormEvent) {
    e.preventDefault();
    if (submittingRef.current || cart.length === 0) return;

    if (hasPausedCartItems) {
      const first = pausedCartNotices.values().next().value;
      onNotify(
        'error',
        first
          ? `${first.packageName} is paused — ${first.title}: ${first.message}`
          : 'One or more packs in your cart are currently paused.'
      );
      return;
    }

    const isDirect = user.customerType === 'NON_REGULAR' && paymentMethod === 'DIRECT_PAYMENT_VERIFY';
    if (isDirect && !directScreenshotUrl) {
      onNotify('error', 'Please upload your payment receipt screenshot before confirming.');
      return;
    }
    setConfirmOpen(true);
  }

  async function executeCheckoutCart() {
    if (submittingRef.current || cart.length === 0 || hasPausedCartItems) return;

    const isDirect = user.customerType === 'NON_REGULAR' && paymentMethod === 'DIRECT_PAYMENT_VERIFY';
    const activeMethodId =
      selectedPaymentMethodId && paymentMethods.some((m) => m.id === selectedPaymentMethodId)
        ? selectedPaymentMethodId
        : paymentMethods[0]?.id || '';
    const chosenMethod = isDirect
      ? paymentMethods.find((m) => m.id === activeMethodId)
      : undefined;

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        order: CustomerOrder;
        orders?: CustomerOrder[];
        insufficientFallback?: boolean;
      }>('/api/v1/customer/orders/cart', {
        method: 'POST',
        body: JSON.stringify({
          items: cart.map((item) => ({
            packageId: item.packageId,
            playerId: item.playerId,
            quantity: item.quantity,
          })),
          paymentMethod: user.customerType === 'REGULAR' ? 'CREDIT_LEDGER' : paymentMethod,
          paymentMethodId: isDirect && chosenMethod ? chosenMethod.id : undefined,
          paymentMethodName:
            isDirect && chosenMethod
              ? `${chosenMethod.name} — ${chosenMethod.accountTitle}`
              : undefined,
          screenshotUrl: isDirect ? directScreenshotUrl : undefined,
          clientRequestId: reqIdRef.current,
        }),
      });

      const placedOrders = res.orders && res.orders.length > 0 ? res.orders : [res.order];
      reqIdRef.current = generateReqId();
      setConfirmOpen(false);
      setDirectScreenshotUrl('');
      onClearCart();
      await onOrderSuccess(placedOrders, Boolean(res.insufficientFallback));
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to place cart orders.');
    } finally {
      setSubmitting(false);
      submittingRef.current = false;
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-4 border-b border-[#22242A]">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight">Order Cart</h1>
          <p className="text-[13px] text-[#71717A] mt-1">
            Review packs grouped by Player ID or switch to Flat List before checkout.
          </p>
        </div>
        {cart.length > 0 && (
          <div className="flex items-center gap-2 shrink-0">
            <div className="inline-flex bg-[#131417] border border-[#22242A] rounded-[4px] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('GROUPED')}
                className={`h-7 px-2.5 text-[12px] font-medium rounded-[3px] transition-colors whitespace-nowrap ${
                  viewMode === 'GROUPED'
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#A1A1AA] hover:text-[#FAFAFA]'
                }`}
              >
                By ID
              </button>
              <button
                type="button"
                onClick={() => setViewMode('LIST')}
                className={`h-7 px-2.5 text-[12px] font-medium rounded-[3px] transition-colors whitespace-nowrap ${
                  viewMode === 'LIST'
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#A1A1AA] hover:text-[#FAFAFA]'
                }`}
              >
                Flat List
              </button>
            </div>
            <button
              type="button"
              onClick={onClearCart}
              className="h-8 px-3 text-[12px] text-[#F87171] border border-[#22242A] hover:border-[#EF4444]/50 rounded-[4px] whitespace-nowrap"
            >
              Clear All
            </button>
          </div>
        )}
      </div>

      {/* CART CONTENTS + CHECKOUT */}
      {cart.length === 0 ? (
        <div className="py-16 text-center bg-[#131417] border border-[#22242A] rounded-[6px] px-4">
          <ShoppingCart className="w-7 h-7 text-[#52525B] mx-auto mb-3" />
          <h2 className="text-[15px] font-medium text-[#FAFAFA]">Your cart is empty</h2>
          <p className="text-[13px] text-[#71717A] mt-1 max-w-md mx-auto">
            Browse the Store and use the Cart button on any package to add single or multiple packs to any Player ID.
          </p>
          <button
            type="button"
            onClick={onGoToStore}
            className="mt-4 h-9 px-4 text-[13px] font-medium border border-[#2A2D35] hover:border-[#2563EB] text-[#FAFAFA] rounded-[4px]"
          >
            Browse Store
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* LEFT: ITEMS */}
          <div className="lg:col-span-7 space-y-3">
            {uniquePlayerIds.length === 0 ? (
              <div className="px-3.5 py-2.5 text-[12px] text-[#BFDBFE] bg-[#2563EB]/10 border border-[#2563EB]/30 rounded-[4px]">
                Redeem code items only — no Player ID required. Delivered codes will appear in your Orders tab.
              </div>
            ) : skipNameCheck ? (
              <div className="px-3.5 py-2.5 text-[12px] text-[#A1A1AA] bg-[#131417] border border-[#22242A] rounded-[4px]">
                Player name check is skipped when more than 2 Player IDs ({uniquePlayerIds.length}) are in the cart. Double-check each ID before confirming.
              </div>
            ) : (
              <div className="px-3.5 py-2.5 text-[12px] text-[#A1A1AA] bg-[#131417] border border-[#22242A] rounded-[4px]">
                {uniquePlayerIds.length} Player ID{uniquePlayerIds.length === 1 ? '' : 's'} in cart · Name check available (up to 2 unique IDs).
              </div>
            )}

            {viewMode === 'GROUPED' ? (
              <div className="space-y-3">
                {groupedByPlayer.map((group) => (
                  <div
                    key={group.playerId}
                    className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden"
                  >
                    <div className="px-4 py-3 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-2 bg-[#16181D]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          {group.isRedeemGroup ? (
                            <span className="text-[13px] font-semibold text-[#60A5FA]">
                              Redeem Codes (No UID)
                            </span>
                          ) : (
                            <>
                              <span className="text-[11px] text-[#71717A]">Player ID</span>
                              <span className="text-[13px] font-mono font-semibold text-[#FAFAFA]">
                                {group.playerId}
                              </span>
                            </>
                          )}
                          {(group.nickname || checkNotes[group.playerId]?.text) && !skipNameCheck && (
                            <span
                              className={`text-[11px] ${
                                checkNotes[group.playerId]?.ok === false
                                  ? 'text-[#F87171]'
                                  : 'text-[#4ADE80]'
                              }`}
                            >
                              · {group.nickname || checkNotes[group.playerId]?.text}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#71717A] font-mono tabular-nums mt-0.5">
                          {group.totalQty} {group.totalQty === 1 ? 'pack' : 'packs'} ·{' '}
                          {formatPkr(group.subtotal)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {!skipNameCheck && group.canVerify && (
                          <button
                            type="button"
                            disabled={checkingId !== null}
                            onClick={() => handleVerifyGroup(group.playerId, group.items[0].packageId)}
                            className="h-7 px-2.5 text-[11px] font-medium border border-[#2A2D35] hover:border-[#2563EB] text-[#E4E4E7] disabled:opacity-40 rounded-[4px] whitespace-nowrap"
                          >
                            {checkingId === group.playerId ? 'Checking...' : 'Check'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onRemovePlayerIdGroup(group.playerId)}
                          aria-label={`Remove all packs for ${group.playerId}`}
                          className="h-7 w-7 flex items-center justify-center text-[#71717A] hover:text-[#F87171] border border-[#2A2D35] hover:border-[#EF4444]/40 rounded-[4px]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="divide-y divide-[#22242A]">
                      {group.items.map((item) => (
                        <div
                          key={item.id}
                          className="px-4 py-3 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium text-[#FAFAFA] truncate">
                              {item.packageName}
                            </div>
                            <div className="text-[11px] text-[#71717A] font-mono tabular-nums mt-0.5">
                              {item.category} · {formatPkr(item.unitPrice)} each
                            </div>
                          </div>
                          <div className="flex items-center gap-3 shrink-0">
                            <div className="flex items-center h-8 bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px]">
                              <button
                                type="button"
                                onClick={() => onUpdateQty(item.id, item.quantity - 1)}
                                aria-label="Decrease quantity"
                                className="w-7 h-full flex items-center justify-center text-[#A1A1AA] hover:text-[#FAFAFA]"
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <span className="w-7 text-center text-[12px] font-mono tabular-nums text-[#FAFAFA]">
                                {item.quantity}
                              </span>
                              <button
                                type="button"
                                disabled={item.quantity >= 100 || totalOrdersCount >= 100}
                                onClick={() => onUpdateQty(item.id, item.quantity + 1)}
                                aria-label="Increase quantity"
                                className="w-7 h-full flex items-center justify-center text-[#A1A1AA] hover:text-[#FAFAFA] disabled:opacity-40"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                            <div className="w-20 text-right text-[13px] font-mono tabular-nums font-medium text-[#FAFAFA]">
                              {formatPkr(item.unitPrice * item.quantity)}
                            </div>
                            <button
                              type="button"
                              onClick={() => onRemoveItem(item.id)}
                              aria-label={`Remove ${item.packageName}`}
                              className="text-[#71717A] hover:text-[#F87171] p-1"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#22242A] text-[12px] font-medium text-[#71717A]">
                      <th className="py-2.5 px-4">Player ID</th>
                      <th className="py-2.5 px-3">Pack</th>
                      <th className="py-2.5 px-3 text-center">Qty</th>
                      <th className="py-2.5 px-3 text-right">Subtotal</th>
                      <th className="py-2.5 px-3 w-10"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#22242A] text-[13px]">
                    {cart.map((item) => (
                      <tr key={item.id} className="hover:bg-[#191B20]">
                        <td className="py-2.5 px-4">
                          {item.playerId === 'REDEEM_CODE' ? (
                            <div className="text-[12px] font-medium text-[#60A5FA]">Redeem Code</div>
                          ) : (
                            <div className="font-mono text-[12px] text-[#FAFAFA]">{item.playerId}</div>
                          )}
                          {item.playerNickname && !skipNameCheck && (
                            <div className="text-[11px] text-[#4ADE80]">{item.playerNickname}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-[#FAFAFA]">{item.packageName}</div>
                          <div className="text-[11px] text-[#71717A] font-mono tabular-nums">
                            {formatPkr(item.unitPrice)}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center justify-center">
                            <div className="inline-flex items-center h-7 bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px]">
                              <button
                                type="button"
                                onClick={() => onUpdateQty(item.id, item.quantity - 1)}
                                className="w-6 h-full flex items-center justify-center text-[#A1A1AA] hover:text-[#FAFAFA]"
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <span className="w-6 text-center text-[12px] font-mono tabular-nums">
                                {item.quantity}
                              </span>
                              <button
                                type="button"
                                disabled={item.quantity >= 100 || totalOrdersCount >= 100}
                                onClick={() => onUpdateQty(item.id, item.quantity + 1)}
                                className="w-6 h-full flex items-center justify-center text-[#A1A1AA] hover:text-[#FAFAFA] disabled:opacity-40"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium">
                          {formatPkr(item.unitPrice * item.quantity)}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => onRemoveItem(item.id)}
                            className="text-[#71717A] hover:text-[#F87171] p-1"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* RIGHT: CHECKOUT SUMMARY */}
          <form
            onSubmit={handleCheckoutCart}
            className="lg:col-span-5 bg-[#131417] border border-[#22242A] rounded-[6px] p-5 space-y-4 lg:sticky lg:top-20"
          >
            <h2 className="text-[15px] font-semibold text-[#FAFAFA]">Checkout Summary</h2>

            <div className="space-y-2 text-[13px] pb-3 border-b border-[#22242A]">
              <div className="flex justify-between text-[#A1A1AA]">
                <span>Unique Player IDs</span>
                <span className="font-mono tabular-nums text-[#FAFAFA]">{uniquePlayerIds.length}</span>
              </div>
              <div className="flex justify-between text-[#A1A1AA]">
                <span>Total Top-Up Orders</span>
                <span className="font-mono tabular-nums text-[#FAFAFA]">{totalOrdersCount}</span>
              </div>
              <div className="flex justify-between text-[#A1A1AA]">
                <span>Name Verification</span>
                <span className="text-[12px] text-[#E4E4E7]">
                  {skipNameCheck ? 'Skipped (>2 IDs)' : 'Enabled (≤2 IDs)'}
                </span>
              </div>
              <div className="flex justify-between items-baseline pt-2 border-t border-[#22242A]">
                <span className="font-medium text-[#FAFAFA]">Total Payable</span>
                <span className="text-[20px] font-semibold font-mono tabular-nums text-[#FAFAFA]">
                  {formatPkr(cartTotalPkr)}
                </span>
              </div>
            </div>

            {user.customerType === 'NON_REGULAR' && (
              <div className="space-y-2.5">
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

                {paymentMethod === 'WALLET_BALANCE' && user.walletBalance < cartTotalPkr && (
                  <p className="text-[12px] text-[#FBBF24]">
                    Your wallet balance is lower than {formatPkr(cartTotalPkr)}. Orders exceeding balance will be sent for manual review.
                  </p>
                )}

                {paymentMethod === 'DIRECT_PAYMENT_VERIFY' && (
                  <div className="space-y-3 pt-1">
                    <div>
                      <div className="text-[12px] text-[#A1A1AA] mb-1.5">Select Payment Account</div>
                      {paymentMethods.length === 0 ? (
                        <div className="text-[12px] text-[#71717A] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] p-3">
                          No payment accounts posted yet.
                        </div>
                      ) : (
                        <div className="space-y-2 max-h-[180px] overflow-y-auto pr-0.5">
                          {paymentMethods.map((pm) => {
                            const active = (selectedPaymentMethodId || paymentMethods[0]?.id) === pm.id;
                            return (
                              <div
                                key={pm.id}
                                onClick={() => setSelectedPaymentMethodId(pm.id)}
                                className={`cursor-pointer bg-[#0B0C0E] border rounded-[4px] p-2.5 flex items-start justify-between gap-2 ${
                                  active
                                    ? 'border-[#2563EB] bg-[#2563EB]/10'
                                    : 'border-[#22242A] hover:border-[#323640]'
                                }`}
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <div className="text-[12px] font-semibold text-[#FAFAFA] truncate">
                                    {pm.name}
                                  </div>
                                  <div className="text-[11px] text-[#A1A1AA] truncate">
                                    {pm.accountTitle}
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <span className="text-[11px] font-mono text-[#E4E4E7] break-all">
                                      {pm.accountNumber}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={(ev) => {
                                        ev.stopPropagation();
                                        onCopy(`cart_pm_${pm.id}`, pm.accountNumber);
                                      }}
                                      className="text-[11px] text-[#60A5FA] hover:underline inline-flex items-center gap-0.5 shrink-0"
                                    >
                                      {copiedKey === `cart_pm_${pm.id}` ? (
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
                                </div>
                                {pm.qrImageUrl && (
                                  <button
                                    type="button"
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      onZoomImage(pm.qrImageUrl);
                                    }}
                                    className="shrink-0 w-11 h-11 bg-white rounded-[3px] p-1 border border-[#22242A]"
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
                        <div className="p-2.5 bg-[#0B0C0E] border border-[#22C55E]/40 rounded-[4px] flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onZoomImage(directScreenshotUrl)}
                            className="flex items-center gap-2 text-left min-w-0"
                          >
                            <img
                              src={directScreenshotUrl}
                              alt="Uploaded payment proof"
                              className="w-11 h-11 object-cover rounded-[3px] border border-[#22242A] shrink-0"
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
                        <label className="flex flex-col items-center justify-center gap-1 py-4 px-3 border border-dashed border-[#2A2D35] hover:border-[#2563EB] rounded-[4px] bg-[#0B0C0E] cursor-pointer text-center">
                          <Upload className={`w-4 h-4 ${uploadingScreenshot ? 'animate-pulse text-[#60A5FA]' : 'text-[#8E929E]'}`} />
                          <span className="text-[12px] text-[#E4E4E7]">
                            {uploadingScreenshot ? 'Uploading...' : 'Click to upload screenshot'}
                          </span>
                          <span className="text-[11px] text-[#71717A]">PNG, JPG, WebP or GIF (max 2.5 MB)</span>
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            disabled={uploadingScreenshot}
                            onChange={(e) =>
                              onUploadReceipt(e, setDirectScreenshotUrl, setUploadingScreenshot)
                            }
                            className="hidden"
                          />
                        </label>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {user.customerType === 'REGULAR' && availableCredit < cartTotalPkr && (
              <p className="text-[12px] text-[#FBBF24]">
                Total exceeds your available credit ({formatPkr(availableCredit)}). Excess orders will be sent for manual confirmation.
              </p>
            )}

            {hasPausedCartItems && (
              <div className="p-3 rounded-[4px] border border-[#EF4444]/40 bg-[#261414] space-y-1.5 text-[12px] text-[#FEE2E2]">
                <div className="font-semibold text-[#FCA5A5]">
                  Checkout paused for {pausedCartNotices.size}{' '}
                  {pausedCartNotices.size === 1 ? 'pack' : 'packs'} in your cart
                </div>
                {Array.from(pausedCartNotices.entries()).map(([pkgId, info]) => (
                  <div key={pkgId} className="leading-snug break-words">
                    <span className="font-medium text-white">{info.packageName}:</span>{' '}
                    {info.title} — {info.message}
                  </div>
                ))}
                <div className="text-[11px] text-[#FCA5A5]/90">
                  Remove the paused pack(s) from your cart to continue.
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={
                submitting ||
                hasPausedCartItems ||
                (user.customerType === 'NON_REGULAR' &&
                  paymentMethod === 'DIRECT_PAYMENT_VERIFY' &&
                  (uploadingScreenshot || !directScreenshotUrl))
              }
              className="w-full h-10 text-[13px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px] transition-colors"
            >
              {hasPausedCartItems
                ? 'Remove Paused Pack(s) to Checkout'
                : submitting
                  ? `Placing ${totalOrdersCount} Orders...`
                  : `Review ${totalOrdersCount} Order${totalOrdersCount === 1 ? '' : 's'} · ${formatPkr(cartTotalPkr)}`}
            </button>
          </form>
        </div>
      )}

      {/* FINAL CART ORDER CONFIRMATION POPUP */}
      {confirmOpen && (
        <div className="fixed inset-0 z-[60] bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-[460px] max-h-[90vh] overflow-y-auto bg-[#131417] border border-[#2A2D35] rounded-[6px] p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[16px] font-semibold text-[#FAFAFA]">Confirm Your Order</h3>
                <p className="text-[12px] text-[#71717A] mt-0.5">
                  Please check every UID, UC / package, and the total amount before confirming.
                </p>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setConfirmOpen(false)}
                className="text-[#71717A] hover:text-[#FAFAFA] disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[4px] divide-y divide-[#22242A] text-[13px]">
              <div className="max-h-[220px] overflow-y-auto divide-y divide-[#22242A]">
                {cart.map((item) => (
                  <div key={item.id} className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-semibold text-[#FAFAFA] truncate">
                        {item.packageName}
                        {item.quantity > 1 && (
                          <span className="text-[#60A5FA] font-mono ml-1">× {item.quantity}</span>
                        )}
                      </div>
                      {item.playerId === 'REDEEM_CODE' ? (
                        <div className="text-[11px] text-[#60A5FA] mt-0.5">Redeem Code (No UID)</div>
                      ) : (
                        <div className="text-[12px] font-mono text-[#A1A1AA] mt-0.5">
                          UID: <span className="text-[#FAFAFA]">{item.playerId}</span>
                          {item.playerNickname && !skipNameCheck && (
                            <span className="text-[#4ADE80] ml-1.5">({item.playerNickname})</span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="font-mono tabular-nums text-[#FAFAFA] shrink-0">
                      {formatPkr(item.unitPrice * item.quantity)}
                    </div>
                  </div>
                ))}
              </div>

              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <span className="text-[#8E929E]">Payment</span>
                <span className="text-[#E4E4E7]">
                  {user.customerType === 'REGULAR'
                    ? 'Credit Ledger'
                    : paymentMethod === 'DIRECT_PAYMENT_VERIFY'
                      ? 'Direct Transfer'
                      : 'Wallet Balance'}
                </span>
              </div>

              <div className="px-3.5 py-3 flex items-baseline justify-between gap-3 bg-[#16181D]">
                <span className="font-medium text-[#FAFAFA]">
                  Total Amount ({totalOrdersCount} order{totalOrdersCount === 1 ? '' : 's'})
                </span>
                <span className="text-[18px] font-semibold font-mono tabular-nums text-[#4ADE80]">
                  {formatPkr(cartTotalPkr)}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setConfirmOpen(false)}
                className="h-9 px-3.5 text-[13px] text-[#A1A1AA] border border-[#2A2D35] hover:border-[#3A3E4A] rounded-[4px] disabled:opacity-40"
              >
                Back / Edit
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={executeCheckoutCart}
                className="h-9 px-4 text-[13px] font-medium bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-50 text-white rounded-[4px]"
              >
                {submitting ? 'Placing Orders...' : 'Confirm & Place Order'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
