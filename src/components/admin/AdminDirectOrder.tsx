import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShoppingBag,
  X,
  Zap,
} from 'lucide-react';
import { apiFetch, ApiError, formatPkr } from '../../lib/api';
import type { AdminOrder, AdminPackage } from '../../types/portal';
import type { ReceiptOrderPayload } from '../../types/receipt';
import type { ExtractDedupeMode } from '../../lib/playerIdExtractor';
import { CustomerReceiptModal } from '../CustomerReceiptModal';
import { PlayerIdExtractorPanel } from '../PlayerIdExtractorPanel';

export interface DirectOrderAcceptedInfo {
  message: string;
  count: number;
  orders: AdminOrder[];
  batchId?: string;
  orderIds?: string[];
}

interface AdminDirectOrderProps {
  initialPackageId?: string | null;
  onClearInitialPackage?: () => void;
  onNotify: (tone: 'success' | 'error', text: string) => void;
  onOrderAccepted?: (info: DirectOrderAcceptedInfo) => void;
}

type DirectFilterTab = 'ALL' | 'ADMIN_ONLY' | 'PUBLIC' | 'IN_STOCK';

interface ConfirmDirectPayload {
  pkg: AdminPackage;
  idsToSend: string[];
  isRedeem: boolean;
  quantity: number;
  totalOrders: number;
  unitPriceMinor: number;
  totalPkr: number;
  salePricePkr?: number;
  customerNote?: string;
  skipWalletDeduction: boolean;
  keepDuplicates: boolean;
  duplicateCount: number;
}

function generateReqId(): string {
  const base =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `dir_${base}`;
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

function normalizeSubtitle(subtitle: string): string {
  return String(subtitle || '')
    .replace(/\bAuto Processing Recipt ava\b/gi, 'Auto Processing Receipt available')
    .replace(/\bRecipt ava\b/gi, 'Receipt available')
    .replace(/\bRecipt\b/gi, 'Receipt');
}

function isErrorLookupMessage(msg: string): boolean {
  return /\b(not found|invalid|unable|failed|error|unavailable|does not exist|wrong)\b/i.test(msg);
}

function routingSummary(pkg: AdminPackage): string {
  if (pkg.routingMode === 'MANUAL_DASHBOARD') return 'Manual';
  if (pkg.preferredProvider === 'RAGNER') return 'Ragner';
  if (pkg.preferredProvider === 'TH_GAMER') return 'TH Gamers';
  if (pkg.preferredProvider === 'GORIB') return 'GORIB';
  if (pkg.routingMode === 'AUTO_BEST_PRICE') return 'Best Price';
  return 'Auto';
}

function DirectProductThumb({ item }: { item: AdminPackage }) {
  const [imgFailed, setImgFailed] = useState(false);
  const displayTitle = dedupeProductLabel(item.name);

  if (item.imageUrl && !imgFailed) {
    return (
      <div className="aspect-[16/10] w-full bg-[#0B0C0E] overflow-hidden border-b border-[#22242A] relative">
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
        {item.visibilityMode === 'ADMIN_ONLY_TEMP' ? 'Admin Only' : item.category}
      </div>
      <div className="text-[16px] font-semibold text-[#E4E4E7] tracking-tight leading-snug line-clamp-2">
        {displayTitle}
      </div>
    </div>
  );
}

export function AdminDirectOrder({
  initialPackageId = null,
  onClearInitialPackage,
  onNotify,
  onOrderAccepted,
}: AdminDirectOrderProps) {
  const [packages, setPackages] = useState<AdminPackage[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<DirectFilterTab>('ALL');
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Selected product modal state
  const [selectedPkg, setSelectedPkg] = useState<AdminPackage | null>(null);
  const [salePricePkr, setSalePricePkr] = useState('');
  const [customerNote, setCustomerNote] = useState('');
  const [skipWalletDeduction, setSkipWalletDeduction] = useState(true);
  const [playerId, setPlayerId] = useState('');
  const [bulkPlayerIds, setBulkPlayerIds] = useState<string[]>(['']);
  const [bulkPasteText, setBulkPasteText] = useState('');
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [dedupeMode, setDedupeMode] = useState<ExtractDedupeMode>('UNIQUE');
  const [quantity, setQuantity] = useState(1);
  const [playerCheckNotes, setPlayerCheckNotes] = useState<Record<string, string>>({});
  const [playerCheckStatus, setPlayerCheckStatus] = useState<Record<string, 'ok' | 'error'>>({});
  const [checkingPlayerKey, setCheckingPlayerKey] = useState<string | null>(null);
  const [confirmPayload, setConfirmPayload] = useState<ConfirmDirectPayload | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Receipt modal fallback for single completed order
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptOrderCode, setReceiptOrderCode] = useState('');
  const [receiptPayload, setReceiptPayload] = useState<ReceiptOrderPayload | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);

  const reqIdRef = useRef<string>(generateReqId());
  const submittingRef = useRef(false);
  const checkingRef = useRef(false);

  const loadPackages = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ packages: AdminPackage[] }>('/api/v1/admin/packages');
      setPackages(res.packages || []);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to load products.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadPackages();
  }, [loadPackages]);

  const openOrderModal = useCallback((pkg: AdminPackage) => {
    setSelectedPkg(pkg);
    setSalePricePkr(String(Number((pkg.price / 100).toFixed(2))));
    setCustomerNote('');
    setSkipWalletDeduction(true);
    setPlayerId('');
    setBulkPlayerIds(['']);
    setBulkPasteText('');
    setShowBulkPaste(false);
    setDedupeMode('UNIQUE');
    setQuantity(1);
    setPlayerCheckNotes({});
    setPlayerCheckStatus({});
    setCheckingPlayerKey(null);
    setConfirmPayload(null);
    reqIdRef.current = generateReqId();
    submittingRef.current = false;
  }, []);

  useEffect(() => {
    if (!initialPackageId || packages.length === 0) return;
    const match = packages.find((p) => p.id === initialPackageId);
    if (match) {
      openOrderModal(match);
    }
    onClearInitialPackage?.();
  }, [initialPackageId, packages, openOrderModal, onClearInitialPackage]);

  const openReceiptForOrder = useCallback(async (ord: AdminOrder) => {
    setReceiptOpen(true);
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

  async function toggleVisibility(pkg: AdminPackage) {
    if (togglingId === pkg.id) return;
    const nextMode: 'PUBLIC' | 'ADMIN_ONLY_TEMP' =
      pkg.visibilityMode === 'ADMIN_ONLY_TEMP' ? 'PUBLIC' : 'ADMIN_ONLY_TEMP';
    setTogglingId(pkg.id);
    const snapshot = packages;
    setPackages((prev) =>
      prev.map((item) => (item.id === pkg.id ? { ...item, visibilityMode: nextMode } : item))
    );
    try {
      await apiFetch(`/api/v1/admin/packages/${pkg.id}/visibility`, {
        method: 'PATCH',
        body: JSON.stringify({ visibilityMode: nextMode }),
      });
      onNotify(
        'success',
        nextMode === 'ADMIN_ONLY_TEMP'
          ? `"${pkg.name}" is now Admin Only (hidden from storefront).`
          : `"${pkg.name}" is now visible on the storefront.`
      );
      await loadPackages();
    } catch (err) {
      setPackages(snapshot);
      onNotify('error', err instanceof ApiError ? err.message : 'Could not update visibility.');
    } finally {
      setTogglingId(null);
    }
  }

  const counts = useMemo(() => {
    const adminOnly = packages.filter((p) => p.visibilityMode === 'ADMIN_ONLY_TEMP').length;
    const publicCount = packages.length - adminOnly;
    const inStock = packages.filter((p) => p.isAvailable).length;
    return { all: packages.length, adminOnly, publicCount, inStock };
  }, [packages]);

  const filteredPackages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return packages.filter((pkg) => {
      if (activeTab === 'ADMIN_ONLY' && pkg.visibilityMode !== 'ADMIN_ONLY_TEMP') return false;
      if (activeTab === 'PUBLIC' && pkg.visibilityMode === 'ADMIN_ONLY_TEMP') return false;
      if (activeTab === 'IN_STOCK' && !pkg.isAvailable) return false;
      if (q) {
        return (
          pkg.name.toLowerCase().includes(q) ||
          (pkg.subtitle || '').toLowerCase().includes(q) ||
          pkg.category.toLowerCase().includes(q) ||
          (pkg.providerRef || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [packages, activeTab, searchQuery]);

  const isRedeemPack = Boolean(selectedPkg && selectedPkg.requiresPlayerId === false);
  const useBulkMode = Boolean(selectedPkg && selectedPkg.requiresPlayerId !== false && selectedPkg.allowBulkIds);

  const effectiveIds = useMemo(() => {
    if (!selectedPkg) return [];
    if (selectedPkg.requiresPlayerId === false) return ['REDEEM_CODE'];
    if (!useBulkMode) {
      const single = playerId.trim();
      return single.length >= 3 ? [single] : [];
    }
    const listIds = bulkPlayerIds.map((s) => s.trim()).filter((s) => s.length >= 3);
    return dedupeMode === 'KEEP_DUPLICATES' ? listIds : Array.from(new Set(listIds));
  }, [selectedPkg, useBulkMode, playerId, bulkPlayerIds, dedupeMode]);

  const activeUnitPriceMinor = useMemo(() => {
    if (!selectedPkg) return 0;
    const custom = Number(salePricePkr);
    if (Number.isFinite(custom) && custom > 0) return Math.round(custom * 100);
    return selectedPkg.price;
  }, [selectedPkg, salePricePkr]);

  const validIdCount = isRedeemPack ? 1 : effectiveIds.length;
  const totalOrders = Math.max(1, validIdCount) * quantity;
  const checkoutTotalMinor = activeUnitPriceMinor * totalOrders;

  const estProfitPkr = useMemo(() => {
    if (!selectedPkg) return null;
    const cost = selectedPkg.convertedCostPkr;
    const unit = Number(salePricePkr);
    if (typeof cost !== 'number' || !Number.isFinite(cost) || !Number.isFinite(unit) || unit <= 0) {
      return null;
    }
    return (unit - cost) * totalOrders;
  }, [selectedPkg, salePricePkr, totalOrders]);

  const skipNameCheck = Boolean(
    !selectedPkg ||
      selectedPkg.requiresPlayerId === false ||
      (useBulkMode && (effectiveIds.length > 2 || bulkPlayerIds.length > 2))
  );

  function handleApplyExtractedIds(
    extractedIds: string[],
    appliedMode: ExtractDedupeMode,
    totalAvailable: number
  ) {
    if (extractedIds.length === 0) return;
    const existingClean = bulkPlayerIds.map((s) => s.trim()).filter(Boolean);
    const combined =
      appliedMode === 'KEEP_DUPLICATES'
        ? [...existingClean, ...extractedIds]
        : Array.from(new Set([...existingClean, ...extractedIds]));
    const capped = combined.slice(0, 100);
    setDedupeMode(appliedMode);
    setBulkPlayerIds(capped.length > 0 ? capped : ['']);
    setBulkPasteText('');
    const truncated = combined.length > 100;
    onNotify(
      'success',
      truncated
        ? `Applied first 100 of ${Math.max(combined.length, totalAvailable)} Player IDs (max 100 per order).`
        : `Applied ${extractedIds.length} Player ID${extractedIds.length === 1 ? '' : 's'} to order (${appliedMode === 'KEEP_DUPLICATES' ? 'keeping duplicates' : 'unique only'}).`
    );
  }

  async function handleVerifyPlayer(rawId: string, key: string) {
    const clean = rawId.trim();
    if (!selectedPkg || clean.length < 3 || checkingRef.current || skipNameCheck) return;
    checkingRef.current = true;
    setCheckingPlayerKey(key);
    try {
      const res = await apiFetch<{ nickname?: string; message: string }>(
        '/api/v1/admin/validate-player',
        {
          method: 'POST',
          body: JSON.stringify({
            packageId: selectedPkg.id,
            playerId: clean,
          }),
        }
      );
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
      checkingRef.current = false;
    }
  }

  function handleReviewSubmit(e: FormEvent) {
    e.preventDefault();
    if (submittingRef.current || !selectedPkg) return;
    if (effectiveIds.length === 0) {
      onNotify('error', 'Enter at least one valid Player ID (minimum 3 characters).');
      return;
    }
    if (effectiveIds.length > 100) {
      onNotify('error', 'Maximum 100 Player IDs per direct order.');
      return;
    }
    if (effectiveIds.length * quantity > 100) {
      onNotify('error', 'Maximum 100 total orders per checkout. Lower quantity or Player IDs.');
      return;
    }
    const parsedSale = salePricePkr.trim() ? Number(salePricePkr) : undefined;
    if (parsedSale !== undefined && (!Number.isFinite(parsedSale) || parsedSale <= 0)) {
      onNotify('error', 'Enter a valid positive sale price (PKR).');
      return;
    }
    const unitMinor =
      parsedSale !== undefined ? Math.round(parsedSale * 100) : Math.round(selectedPkg.price);
    const uniqueSetSize = new Set(effectiveIds).size;
    setConfirmPayload({
      pkg: selectedPkg,
      idsToSend: effectiveIds,
      isRedeem: isRedeemPack,
      quantity,
      totalOrders: effectiveIds.length * quantity,
      unitPriceMinor: unitMinor,
      totalPkr: unitMinor * effectiveIds.length * quantity,
      salePricePkr: parsedSale !== undefined ? Number(parsedSale.toFixed(2)) : undefined,
      customerNote: customerNote.trim() || undefined,
      skipWalletDeduction,
      keepDuplicates: dedupeMode === 'KEEP_DUPLICATES',
      duplicateCount: Math.max(0, effectiveIds.length - uniqueSetSize),
    });
  }

  async function executePlaceDirectOrder() {
    if (submittingRef.current || !confirmPayload) return;
    const payload = confirmPayload;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        status?: string;
        batchId?: string;
        orderIds?: string[];
        count: number;
        orders: AdminOrder[];
      }>('/api/v1/admin/orders/direct', {
        method: 'POST',
        body: JSON.stringify({
          packageId: payload.pkg.id,
          playerId: payload.idsToSend.length === 1 ? payload.idsToSend[0] : '',
          playerIds: payload.idsToSend.length > 1 ? payload.idsToSend : undefined,
          quantity: payload.quantity,
          salePricePkr: payload.salePricePkr,
          directCustomerNote: payload.customerNote || 'Direct Customer',
          skipWalletDeduction: payload.skipWalletDeduction,
          keepDuplicates: payload.keepDuplicates || undefined,
          clientRequestId: reqIdRef.current,
        }),
      });
      const count = res.count || res.orders?.length || 1;
      const codesPreview =
        res.orders && res.orders.length <= 4
          ? ` (${res.orders.map((o) => o.orderCode).join(', ')})`
          : '';
      const msg =
        res.status === 'ACCEPTED'
          ? `${count} direct order${count > 1 ? 's' : ''} queued${codesPreview} — tracking live in Orders & Chat.`
          : `Placed ${count} direct order${count > 1 ? 's' : ''}${codesPreview}.`;

      setConfirmPayload(null);
      setSelectedPkg(null);
      reqIdRef.current = generateReqId();

      if (onOrderAccepted) {
        onOrderAccepted({
          message: msg,
          count,
          orders: res.orders || [],
          batchId: res.batchId,
          orderIds: res.orderIds || (res.orders || []).map((o) => o.id),
        });
      } else {
        onNotify('success', msg);
        if (Array.isArray(res.orders) && res.orders.length === 1) {
          const ord = res.orders[0];
          if (
            ord.orderStatus === 'COMPLETED' &&
            !ord.isBulkOrder &&
            ord.receiptType &&
            ord.receiptType !== 'NONE' &&
            ord.playerId !== 'REDEEM_CODE'
          ) {
            void openReceiptForOrder(ord);
          }
        }
      }
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to place direct order.');
    } finally {
      setSubmitting(false);
      submittingRef.current = false;
    }
  }

  return (
    <div className="space-y-6 min-w-0">
      {/* Header row matching customer storefront polish */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-[20px] font-semibold tracking-tight text-[#FAFAFA]">
            Direct Order
          </h1>
          <p className="text-[13px] text-[#8E929E] mt-0.5">
            Place direct orders for storefront or Admin Only items. Orders queue automatically with zero extra dispatch steps.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-64">
            <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search products..."
              className="w-full h-9 pl-8 pr-8 text-[13px] bg-[#131417] border border-[#22242A] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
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
          <button
            type="button"
            onClick={() => void loadPackages()}
            aria-label="Refresh direct order products"
            className="h-9 w-9 flex items-center justify-center bg-[#131417] border border-[#22242A] rounded-[4px] text-[#A1A1AA] hover:text-[#FAFAFA] shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Clean underline tabs matching CustomerPortal */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 border-b border-[#22242A]">
        {([
          { key: 'ALL', label: `All (${counts.all})` },
          { key: 'ADMIN_ONLY', label: `Admin Only (${counts.adminOnly})` },
          { key: 'PUBLIC', label: `Storefront (${counts.publicCount})` },
          { key: 'IN_STOCK', label: `In Stock (${counts.inStock})` },
        ] as Array<{ key: DirectFilterTab; label: string }>).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            className={`px-3 pb-2.5 text-[13px] font-medium whitespace-nowrap border-b-2 transition-colors ${
              activeTab === tab.key
                ? 'border-[#2563EB] text-[#FAFAFA]'
                : 'border-transparent text-[#71717A] hover:text-[#D4D4D8]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Product Grid */}
      {loading ? (
        <div className="py-20 text-center text-[13px] text-[#71717A]">
          Loading direct order products...
        </div>
      ) : packages.length === 0 ? (
        <div className="py-20 text-center bg-[#131417] border border-[#22242A] rounded-[6px] px-4">
          <ShoppingBag className="w-7 h-7 text-[#52525B] mx-auto mb-3" />
          <h2 className="text-[15px] font-medium text-[#FAFAFA]">No products available yet</h2>
          <p className="text-[13px] text-[#71717A] mt-1 max-w-[400px] mx-auto">
            Add items from <span className="text-[#E4E4E7]">All Items</span> using one-click <span className="text-[#E4E4E7]">Add to Direct</span>, or publish products in <span className="text-[#E4E4E7]">Products &amp; Prices</span>.
          </p>
        </div>
      ) : filteredPackages.length === 0 ? (
        <div className="py-16 text-center text-[13px] text-[#71717A] bg-[#131417] border border-[#22242A] rounded-[6px]">
          {activeTab === 'ADMIN_ONLY'
            ? 'No Admin Only products yet. Use "Add to Direct" in All Items to add private packs in one click.'
            : 'No products match your search or filter.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredPackages.map((pkg) => {
            const isAdminOnly = pkg.visibilityMode === 'ADMIN_ONLY_TEMP';
            const displaySubtitle = pkg.subtitle
              ? normalizeSubtitle(pkg.subtitle)
              : pkg.providerRef
                ? `SKU: ${pkg.providerRef}`
                : '';

            return (
              <article
                key={pkg.id}
                className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden flex flex-col hover:border-[#323640] transition-colors"
              >
                <DirectProductThumb item={pkg} />
                <div className="p-4 flex flex-col flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-[14px] font-semibold text-[#FAFAFA] leading-snug line-clamp-2">
                      {dedupeProductLabel(pkg.name)}
                    </h3>
                    {isAdminOnly && (
                      <span className="shrink-0 inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-[3px] bg-[#F59E0B]/15 text-[#FBBF24] border border-[#F59E0B]/35">
                        <Shield className="w-2.5 h-2.5" />
                        Admin
                      </span>
                    )}
                  </div>

                  {displaySubtitle && (
                    <p className="text-[12px] text-[#A1A1AA] mt-1 line-clamp-2">
                      {displaySubtitle}
                    </p>
                  )}

                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#71717A]">
                    <span>{routingSummary(pkg)}</span>
                    {pkg.convertedCostPkr != null && (
                      <>
                        <span>·</span>
                        <span className="font-mono tabular-nums">
                          Cost Rs. {pkg.convertedCostPkr.toFixed(0)}
                        </span>
                      </>
                    )}
                    {pkg.requiresPlayerId === false && (
                      <>
                        <span>·</span>
                        <span className="text-[#60A5FA]">Redeem code</span>
                      </>
                    )}
                    {pkg.tempRemoved && (
                      <>
                        <span>·</span>
                        <span className="text-[#FCA5A5]">Temp off on store</span>
                      </>
                    )}
                    {pkg.autoHiddenByLowBalance && (
                      <>
                        <span>·</span>
                        <span className="text-[#FBBF24]">Low bal hidden</span>
                      </>
                    )}
                  </div>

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
                        disabled={togglingId === pkg.id}
                        onClick={() => void toggleVisibility(pkg)}
                        title={
                          isAdminOnly
                            ? 'Make visible to customers on storefront'
                            : 'Hide from storefront (Admin Only)'
                        }
                        className="h-9 px-2.5 text-[11.5px] font-medium border border-[#2A2D35] hover:border-[#3A3E4A] text-[#A1A1AA] hover:text-[#FAFAFA] rounded-[4px] transition-colors whitespace-nowrap disabled:opacity-40"
                      >
                        {isAdminOnly ? 'Public' : 'Isolate'}
                      </button>
                      <button
                        type="button"
                        onClick={() => openOrderModal(pkg)}
                        className="h-9 px-4 text-[13px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                      >
                        <Zap className="w-3.5 h-3.5" />
                        Order
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* CLEAN DIRECT ORDER MODAL — matches CustomerOrderModal visual polish */}
      {selectedPkg && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => !submitting && setSelectedPkg(null)}
        >
          <form
            onSubmit={handleReviewSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-[460px] max-h-[90dvh] flex flex-col bg-[#131417] border border-[#22242A] rounded-t-[12px] sm:rounded-[6px] overflow-hidden"
          >
            {/* Header */}
            <div className="px-4 sm:px-5 pt-4 pb-3 border-b border-[#22242A] flex items-start justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-[16px] font-semibold text-[#FAFAFA] leading-snug truncate">
                    {dedupeProductLabel(selectedPkg.name)}
                  </h3>
                  {selectedPkg.visibilityMode === 'ADMIN_ONLY_TEMP' && (
                    <span className="text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-[3px] bg-[#F59E0B]/15 text-[#FBBF24] border border-[#F59E0B]/35 shrink-0">
                      Admin Only
                    </span>
                  )}
                </div>
                {selectedPkg.subtitle && (
                  <p className="text-[12px] text-[#A1A1AA] mt-0.5">
                    {normalizeSubtitle(selectedPkg.subtitle)}
                  </p>
                )}
                <p className="text-[13px] text-[#71717A] mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  <span>{routingSummary(selectedPkg)}</span>
                  <span>·</span>
                  <span className="font-mono text-[#FAFAFA]">
                    {formatPkr(activeUnitPriceMinor)}
                  </span>
                  {totalOrders > 1 && (
                    <span className="font-mono text-[#60A5FA]">
                      × {totalOrders} = {formatPkr(checkoutTotalMinor)}
                    </span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => !submitting && setSelectedPkg(null)}
                aria-label="Close modal"
                className="w-8 h-8 rounded-[4px] flex items-center justify-center text-[#71717A] hover:text-[#FAFAFA] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
              {selectedPkg.requiresPlayerId === false ? (
                <div className="px-3.5 py-3 rounded-[4px] border border-[#2563EB]/30 bg-[#2563EB]/10 text-[12px] text-[#BFDBFE]">
                  No Player ID required. The redeem code will appear in order history after completion.
                </div>
              ) : useBulkMode ? (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[12px] text-[#A1A1AA]">
                      Player IDs ({effectiveIds.length}/100)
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
                      const key = `dir_bulk_${idx}`;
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
                            {selectedPkg.enableNameVerification !== false && !skipNameCheck && (
                              <button
                                type="button"
                                disabled={checkingPlayerKey !== null || val.trim().length < 3}
                                onClick={() => void handleVerifyPlayer(val, key)}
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
                          {playerCheckNotes[key] && !skipNameCheck && (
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

                  <div className="pt-1 border-t border-[#22242A] space-y-2">
                    <button
                      type="button"
                      onClick={() => setShowBulkPaste((v) => !v)}
                      className="w-full flex items-center justify-between text-[12px] text-[#A1A1AA] hover:text-[#FAFAFA] py-1"
                    >
                      <span>Extract IDs from WhatsApp / raw text</span>
                      {showBulkPaste ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>
                    {showBulkPaste && (
                      <PlayerIdExtractorPanel
                        rawText={bulkPasteText}
                        onRawTextChange={setBulkPasteText}
                        onApplyIds={handleApplyExtractedIds}
                        dedupeMode={dedupeMode}
                        onDedupeModeChange={setDedupeMode}
                        allowKeepDuplicates={true}
                        maxIds={100}
                        existingCount={bulkPlayerIds.map((s) => s.trim()).filter(Boolean).length}
                      />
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
                      placeholder="Enter numeric Player ID"
                      className="flex-1 h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] focus:outline-none focus:border-[#2563EB]"
                    />
                    {selectedPkg.enableNameVerification !== false && (
                      <button
                        type="button"
                        disabled={checkingPlayerKey !== null || playerId.trim().length < 3}
                        onClick={() => void handleVerifyPlayer(playerId, 'single')}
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

              {/* Quantity stepper */}
              <div className="flex items-center justify-between gap-3 pt-1">
                <div>
                  <label className="block text-[12px] text-[#A1A1AA]">Quantity</label>
                  <div className="text-[11px] text-[#71717A] font-mono tabular-nums">
                    {validIdCount > 1
                      ? `${validIdCount} IDs × ${quantity} = ${totalOrders} orders · ${formatPkr(checkoutTotalMinor)}`
                      : `${quantity} ${quantity === 1 ? 'pack' : 'packs'} · ${formatPkr(checkoutTotalMinor)}`}
                  </div>
                </div>
                <div className="flex items-center h-9 bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px]">
                  <button
                    type="button"
                    disabled={quantity <= 1}
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    aria-label="Decrease quantity"
                    className="w-9 h-full flex items-center justify-center text-[#A1A1AA] hover:text-[#FAFAFA] disabled:opacity-40"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="w-9 text-center text-[13px] font-mono tabular-nums text-[#FAFAFA]">
                    {quantity}
                  </span>
                  <button
                    type="button"
                    disabled={
                      quantity >= 100 ||
                      Math.max(1, effectiveIds.length) * (quantity + 1) > 100
                    }
                    onClick={() => setQuantity((q) => Math.min(100, q + 1))}
                    aria-label="Increase quantity"
                    className="w-9 h-full flex items-center justify-center text-[#A1A1AA] hover:text-[#FAFAFA] disabled:opacity-40"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Clean sale price & note inputs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-[#22242A]">
                <div>
                  <label className="block text-[12px] text-[#A1A1AA] mb-1">
                    Sale Price (PKR)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    value={salePricePkr}
                    onChange={(e) => setSalePricePkr(e.target.value)}
                    placeholder={(selectedPkg.price / 100).toFixed(0)}
                    className="w-full h-9 px-3 text-[13px] font-mono tabular-nums bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#A1A1AA] mb-1">
                    Customer Note (optional)
                  </label>
                  <input
                    type="text"
                    maxLength={160}
                    value={customerNote}
                    onChange={(e) => setCustomerNote(e.target.value)}
                    placeholder="e.g. Ali WhatsApp"
                    className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#FAFAFA] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <label className="inline-flex items-center gap-2 text-[#D4D4D8] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={skipWalletDeduction}
                    onChange={(e) => setSkipWalletDeduction(e.target.checked)}
                    className="w-4 h-4 accent-[#2563EB]"
                  />
                  <span>Paid externally (skip wallet deduction)</span>
                </label>
                {estProfitPkr !== null && (
                  <span
                    className={`font-mono text-[11.5px] tabular-nums font-medium ${
                      estProfitPkr >= 0 ? 'text-[#4ADE80]' : 'text-[#FCA5A5]'
                    }`}
                  >
                    Est. profit: {estProfitPkr >= 0 ? '+' : ''}Rs. {estProfitPkr.toFixed(0)}
                  </span>
                )}
              </div>
            </div>

            {/* Sticky bottom bar */}
            <div className="px-4 sm:px-5 py-3 border-t border-[#22242A] bg-[#0F1013] flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setSelectedPkg(null)}
                className="h-11 sm:h-9 px-3.5 text-[13px] text-[#A1A1AA] border border-[#2A2D35] rounded-[4px] hover:text-[#FAFAFA] disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || (!isRedeemPack && effectiveIds.length === 0)}
                className="h-11 sm:h-9 px-5 text-[13px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-[4px] whitespace-nowrap flex-1 sm:flex-initial"
              >
                {totalOrders > 1
                  ? `Review (${totalOrders}) · ${formatPkr(checkoutTotalMinor)}`
                  : `Review Order · ${formatPkr(checkoutTotalMinor)}`}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* FINAL CONFIRMATION POPUP */}
      {confirmPayload && (
        <div className="fixed inset-0 z-[60] bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-[420px] bg-[#131417] border border-[#2A2D35] rounded-[6px] p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[16px] font-semibold text-[#FAFAFA]">
                  Confirm Direct Order
                </h3>
                <p className="text-[12px] text-[#71717A] mt-0.5">
                  Double-check the package, Player ID, and amount. Order queues immediately after confirming.
                </p>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setConfirmPayload(null)}
                className="text-[#71717A] hover:text-[#FAFAFA] disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-[#0B0C0E] border border-[#22242A] rounded-[4px] divide-y divide-[#22242A] text-[13px]">
              <div className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                <span className="text-[#8E929E] shrink-0">Package</span>
                <span className="font-semibold text-[#FAFAFA] text-right">
                  {confirmPayload.pkg.name}
                  {confirmPayload.quantity > 1 && (
                    <span className="text-[#60A5FA] font-mono ml-1">
                      × {confirmPayload.quantity}
                    </span>
                  )}
                </span>
              </div>

              <div className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                <span className="text-[#8E929E] shrink-0">
                  {confirmPayload.isRedeem
                    ? 'Delivery'
                    : confirmPayload.idsToSend.length > 1
                      ? `Player IDs (${confirmPayload.idsToSend.length})`
                      : 'Player ID'}
                </span>
                <div className="text-right max-h-[120px] overflow-y-auto space-y-0.5">
                  {confirmPayload.isRedeem ? (
                    <span className="text-[#60A5FA] font-medium">Redeem Code (No ID)</span>
                  ) : (
                    confirmPayload.idsToSend.map((uid, idx) => (
                      <div key={`${uid}-${idx}`} className="font-mono font-semibold text-[#FAFAFA]">
                        {uid}
                      </div>
                    ))
                  )}
                  {confirmPayload.duplicateCount > 0 && (
                    <div className="text-[11px] text-[#FBBF24] pt-0.5">
                      Includes {confirmPayload.duplicateCount} duplicate entr{confirmPayload.duplicateCount === 1 ? 'y' : 'ies'} (queued sequentially per ID)
                    </div>
                  )}
                  {!confirmPayload.isRedeem &&
                    confirmPayload.idsToSend.length === 1 &&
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

              {confirmPayload.customerNote && (
                <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <span className="text-[#8E929E]">Customer Note</span>
                  <span className="text-[#E4E4E7] truncate max-w-[220px]">
                    {confirmPayload.customerNote}
                  </span>
                </div>
              )}

              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <span className="text-[#8E929E]">Payment</span>
                <span className="text-[#E4E4E7]">
                  {confirmPayload.skipWalletDeduction
                    ? 'Paid Externally (Skip Wallet)'
                    : 'Admin Direct'}
                </span>
              </div>

              <div className="px-3.5 py-3 flex items-baseline justify-between gap-3 bg-[#16181D]">
                <span className="font-medium text-[#FAFAFA]">
                  Total Amount
                  {confirmPayload.totalOrders > 1
                    ? ` (${confirmPayload.totalOrders} orders)`
                    : ''}
                </span>
                <span className="text-[18px] font-semibold font-mono tabular-nums text-[#4ADE80]">
                  {formatPkr(confirmPayload.totalPkr)}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setConfirmPayload(null)}
                className="h-9 px-3.5 text-[13px] text-[#A1A1AA] border border-[#2A2D35] hover:border-[#3A3E4A] rounded-[4px] disabled:opacity-40"
              >
                Back / Edit
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void executePlaceDirectOrder()}
                className="h-9 px-4 text-[13px] font-medium bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-50 text-white rounded-[4px]"
              >
                {submitting ? 'Queueing...' : 'Confirm & Place Order'}
              </button>
            </div>
          </div>
        </div>
      )}

      <CustomerReceiptModal
        open={receiptOpen}
        loading={receiptLoading}
        orderCode={receiptOrderCode}
        receipt={receiptPayload}
        errorMessage={receiptError}
        onClose={() => setReceiptOpen(false)}
      />
    </div>
  );
}
