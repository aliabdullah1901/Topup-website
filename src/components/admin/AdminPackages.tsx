import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calculator,
  Clock,
  ImageIcon,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react';
import { PRODUCT_ROUTING_OPTIONS, ProductFormModal } from './ProductFormModal';
import { apiFetch, ApiError, formatPkr } from '../../lib/api';
import type {
  AdminCategory,
  AdminPackage,
  PriceGroupRecord,
  PricingSettings,
  RoutingMode,
} from '../../types/portal';
import { StatusTag } from '../StatusTag';

interface AdminPackagesProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
  onOpenDirectOrder?: (pkgId?: string | null) => void;
}

function getRoutingLabel(mode: RoutingMode): string {
  return PRODUCT_ROUTING_OPTIONS.find((o) => o.value === mode)?.label || mode;
}

export function AdminPackages({ onNotify, onOpenDirectOrder }: AdminPackagesProps) {
  const [packages, setPackages] = useState<AdminPackage[]>([]);
  const [categories, setCategories] = useState<AdminCategory[]>([]);
  const [priceGroups, setPriceGroups] = useState<PriceGroupRecord[]>([]);
  const [pricingRate, setPricingRate] = useState('292');
  const [targetMinPkr, setTargetMinPkr] = useState('20');
  const [targetMaxPkr, setTargetMaxPkr] = useState('30');
  const [savingPricing, setSavingPricing] = useState(false);
  const [applyingPkgId, setApplyingPkgId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [stockFilter, setStockFilter] = useState<'ALL' | 'IN_STOCK' | 'OUT'>('ALL');
  const [modeFilter, setModeFilter] = useState<'ALL' | 'AUTO' | 'MANUAL'>('ALL');

  // Unified Add / Edit Product Modal State
  const [modalMode, setModalMode] = useState<'closed' | 'add' | 'edit'>('closed');
  const [editingPkg, setEditingPkg] = useState<AdminPackage | null>(null);
  const [tempModalPkg, setTempModalPkg] = useState<AdminPackage | null>(null);
  const [tempToggleValue, setTempToggleValue] = useState<boolean>(true);
  const [tempReason, setTempReason] = useState<string>('');
  const [tempDurationMinutes, setTempDurationMinutes] = useState<number | null>(null);
  const [savingTemp, setSavingTemp] = useState(false);
  const [archivePromptPkg, setArchivePromptPkg] = useState<{
    pkg: AdminPackage;
    count: number;
    message: string;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [pkgRes, catRes, grpRes] = await Promise.all([
        apiFetch<{ packages: AdminPackage[]; pricingSettings?: PricingSettings }>('/api/v1/admin/packages'),
        apiFetch<{ categories: AdminCategory[] }>('/api/v1/admin/categories'),
        apiFetch<{ groups: PriceGroupRecord[] }>('/api/v1/admin/price-groups'),
      ]);
      setPackages(pkgRes.packages);
      if (pkgRes.pricingSettings) {
        setPricingRate(String(pkgRes.pricingSettings.usdToPkrRate));
        setTargetMinPkr(String(pkgRes.pricingSettings.targetProfitMinPkr));
        setTargetMaxPkr(String(pkgRes.pricingSettings.targetProfitMaxPkr));
      }
      setCategories(catRes.categories);
      setPriceGroups(grpRes.groups || []);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to load products.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  async function togglePackageVisibility(
    pkg: AdminPackage,
    patch: {
      tempRemoved?: boolean;
      tempRemovedReason?: string;
      tempRemovedUntil?: string | null;
      visibilityMode?: 'PUBLIC' | 'ADMIN_ONLY_TEMP';
      autoHiddenByLowBalance?: boolean;
    },
    label: string
  ) {
    if (deletingId === pkg.id) return;
    setDeletingId(pkg.id);
    const snapshot = packages;
    setPackages((prev) =>
      prev.map((item) => (item.id === pkg.id ? { ...item, ...patch } : item))
    );
    try {
      const res = await apiFetch<{ package?: Partial<AdminPackage> }>(
        `/api/v1/admin/packages/${encodeURIComponent(pkg.id)}/visibility`,
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }
      );
      if (res?.package) {
        setPackages((prev) =>
          prev.map((item) =>
            item.id === pkg.id ? { ...item, ...res.package } : item
          )
        );
      }
      onNotify('success', `${label}: ${pkg.name}`);
      await loadData();
    } catch (err) {
      setPackages(snapshot);
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to update visibility.');
    } finally {
      setDeletingId(null);
    }
  }

  function openTempModal(pkg: AdminPackage) {
    setTempModalPkg(pkg);
    setTempToggleValue(Boolean(pkg.tempRemoved));
    setTempReason(pkg.tempRemovedReason || '');
    setTempDurationMinutes(null);
  }

  async function saveTempModal() {
    if (!tempModalPkg || savingTemp) return;
    const pkg = tempModalPkg;
    const nextRemoved = tempToggleValue;
    const nextReason = tempReason.trim().slice(0, 160);
    const nextUntil =
      nextRemoved && tempDurationMinutes && tempDurationMinutes > 0
        ? new Date(Date.now() + tempDurationMinutes * 60 * 1000).toISOString()
        : null;

    const patch = {
      tempRemoved: nextRemoved,
      tempRemovedReason: nextRemoved ? nextReason : '',
      tempRemovedUntil: nextRemoved ? nextUntil : null,
    };

    const snapshot = packages;
    setSavingTemp(true);
    setPackages((prev) =>
      prev.map((item) => (item.id === pkg.id ? { ...item, ...patch } : item))
    );

    try {
      const res = await apiFetch<{ package?: Partial<AdminPackage> }>(
        `/api/v1/admin/packages/${encodeURIComponent(pkg.id)}/visibility`,
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }
      );
      if (res?.package) {
        setPackages((prev) =>
          prev.map((item) =>
            item.id === pkg.id ? { ...item, ...res.package } : item
          )
        );
      }
      setTempModalPkg(null);
      onNotify(
        'success',
        nextRemoved
          ? `Temp disabled: ${pkg.name}${tempDurationMinutes ? ` (${tempDurationMinutes >= 60 ? `${tempDurationMinutes / 60}h` : `${tempDurationMinutes}m`})` : ''}`
          : `Temp enabled on storefront: ${pkg.name}`
      );
      await loadData();
    } catch (err) {
      setPackages(snapshot);
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to save Temp setting.');
    } finally {
      setSavingTemp(false);
    }
  }

  async function runLowBalanceCheck(provider: 'RAGNER' | 'GORIB' | 'TH_GAMERS') {
    if (deletingId === `bal_${provider}`) return;
    setDeletingId(`bal_${provider}`);
    try {
      const res = await apiFetch<{ status: string; reason: string; ok: boolean }>(
        `/api/v1/admin/providers/${provider}/check-low-balance-hide`,
        { method: 'POST', body: JSON.stringify({ thresholdUsd: 5, hysteresisUsd: 2, cooldownMinutes: 15 }) }
      );
      onNotify(res.ok ? 'success' : 'error', `${provider}: ${res.reason}`);
      await loadData();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Low-balance check failed.');
    } finally {
      setDeletingId(null);
    }
  }

  async function handleSavePricing() {
    const rate = Number(pricingRate);
    const minP = Number(targetMinPkr);
    const maxP = Number(targetMaxPkr);
    if (!Number.isFinite(rate) || rate < 1 || rate > 5000) {
      onNotify('error', 'Enter a valid USD to PKR rate (1 – 5000).');
      return;
    }
    if (!Number.isFinite(minP) || minP < 0 || !Number.isFinite(maxP) || maxP < minP) {
      onNotify('error', 'Target profit max must be a finite number >= min.');
      return;
    }
    setSavingPricing(true);
    try {
      await apiFetch('/api/v1/admin/pricing/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          usdToPkrRate: Number(rate.toFixed(2)),
          targetProfitMinPkr: Number(minP.toFixed(2)),
          targetProfitMaxPkr: Number(maxP.toFixed(2)),
        }),
      });
      onNotify('success', 'USD/PKR pricing rate saved. Live pack prices were not changed.');
      await loadData();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to save pricing settings.');
    } finally {
      setSavingPricing(false);
    }
  }

  async function handleApplySuggested(pkg: AdminPackage) {
    const fallbackMid =
      pkg.suggestedMinPkr != null && pkg.suggestedMaxPkr != null
        ? Math.ceil((pkg.suggestedMinPkr + pkg.suggestedMaxPkr) / 2)
        : null;
    const targetPricePkr = pkg.suggestedTargetPkr ?? fallbackMid;
    if (targetPricePkr == null) return;
    const targetMinorUnits = Math.round(targetPricePkr * 100);
    setApplyingPkgId(pkg.id);
    try {
      await apiFetch(`/api/v1/admin/packages/${encodeURIComponent(pkg.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ price: targetMinorUnits }),
      });
      onNotify('success', `Updated "${pkg.name}" to Rs. ${targetPricePkr.toLocaleString('en-US')}.`);
      await loadData();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to apply suggested price.');
    } finally {
      setApplyingPkgId(null);
    }
  }

  useEffect(() => {
    loadData();
  }, [loadData]);

  function openAddModal() {
    setEditingPkg(null);
    setModalMode('add');
  }

  function openEditModal(pkg: AdminPackage) {
    setEditingPkg(pkg);
    setModalMode('edit');
  }

  function closeModal() {
    setModalMode('closed');
    setEditingPkg(null);
  }

  async function handleDelete(pkg: AdminPackage, archiveOnActive = false) {
    setDeletingId(pkg.id);
    try {
      const qs = archiveOnActive ? '?archiveOnActive=true' : '';
      const res = await apiFetch<{
        ok: boolean;
        archivedInstead?: boolean;
        archivedOrders?: number;
        count?: number;
      }>(
        `/api/v1/admin/packages/${encodeURIComponent(pkg.id)}${qs}`,
        { method: 'DELETE' }
      );
      setArchivePromptPkg(null);
      if (res?.archivedInstead) {
        onNotify(
          'success',
          `Hid & archived "${pkg.name}" while ${res.count || 0} active order(s) finish.`
        );
      } else {
        const archived = res?.archivedOrders || 0;
        onNotify(
          'success',
          archived > 0
            ? `Deleted "${pkg.name}". Preserved ${archived} past order(s) in order history.`
            : `Deleted "${pkg.name}".`
        );
      }
      await loadData();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'PACKAGE_IN_USE' && !archiveOnActive) {
        const activeCount = Number((err.details as any)?.count || 0);
        setArchivePromptPkg({
          pkg,
          count: activeCount,
          message: err.message,
        });
      } else {
        onNotify('error', err instanceof ApiError ? err.message : 'Cannot delete product.');
      }
    } finally {
      setDeletingId(null);
    }
  }

  const filteredPackages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return packages.filter((pkg) => {
      if (categoryFilter !== 'ALL' && pkg.categoryId !== categoryFilter) return false;
      if (stockFilter === 'IN_STOCK' && !pkg.isAvailable) return false;
      if (stockFilter === 'OUT' && pkg.isAvailable) return false;
      if (modeFilter === 'MANUAL' && pkg.routingMode !== 'MANUAL_DASHBOARD') return false;
      if (modeFilter === 'AUTO' && pkg.routingMode === 'MANUAL_DASHBOARD') return false;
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
  }, [packages, searchQuery, categoryFilter, stockFilter, modeFilter]);

  const inStockCount = packages.filter((p) => p.isAvailable).length;
  const manualCount = packages.filter((p) => p.routingMode === 'MANUAL_DASHBOARD').length;

  return (
    <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-x-clip min-w-0">
      <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[14px] font-semibold text-[#F4F4F5]">
            Products &amp; Prices (PKR)
          </h2>
          <p className="text-[12px] text-[#8E929E] mt-0.5 font-mono tabular-nums">
            Total: {packages.length} · In stock: {inStockCount} · Manual: {manualCount}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => loadData()}
            className="h-8 px-2.5 text-[12px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[4px] flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            disabled={packages.length === 0}
            onClick={() => onOpenDirectOrder?.(null)}
            className="h-8 px-3 text-[12px] font-medium text-[#93C5FD] hover:text-white border border-[#2563EB]/50 bg-[#2563EB]/10 hover:bg-[#2563EB]/20 disabled:opacity-40 rounded-[4px] flex items-center gap-1.5 whitespace-nowrap"
          >
            <ShoppingCart className="w-3.5 h-3.5" />
            Direct Order
          </button>
          <button
            type="button"
            disabled={Boolean(deletingId?.startsWith('bal_'))}
            onClick={() => runLowBalanceCheck('RAGNER')}
            className="h-8 px-2.5 text-[11.5px] text-[#FBBF24] hover:bg-[#F59E0B]/10 border border-[#F59E0B]/40 disabled:opacity-40 rounded-[4px] whitespace-nowrap"
            title="Refresh live balance & fail-closed auto-hide check for Ragner"
          >
            {deletingId === 'bal_RAGNER' ? 'Checking...' : 'Check Ragner Bal'}
          </button>
          <button
            type="button"
            disabled={Boolean(deletingId?.startsWith('bal_'))}
            onClick={() => runLowBalanceCheck('TH_GAMERS')}
            className="h-8 px-2.5 text-[11.5px] text-[#FBBF24] hover:bg-[#F59E0B]/10 border border-[#F59E0B]/40 disabled:opacity-40 rounded-[4px] whitespace-nowrap"
            title="Refresh live balance & fail-closed auto-hide check for TH Gamers"
          >
            {deletingId === 'bal_TH_GAMERS' ? 'Checking...' : 'Check TH Bal'}
          </button>
          <button
            type="button"
            disabled={Boolean(deletingId?.startsWith('bal_'))}
            onClick={() => runLowBalanceCheck('GORIB')}
            className="h-8 px-2.5 text-[11.5px] text-[#FBBF24] hover:bg-[#F59E0B]/10 border border-[#F59E0B]/40 disabled:opacity-40 rounded-[4px] whitespace-nowrap"
            title="Refresh live balance & fail-closed auto-hide check for GORIB"
          >
            {deletingId === 'bal_GORIB' ? 'Checking...' : 'Check GORIB Bal'}
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="h-8 px-3 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Product
          </button>
        </div>
      </div>

      {/* USD -> PKR Pricing Settings Bar */}
      <div className="px-4 py-3 border-b border-[#22242A] bg-[#101216] flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-[10.5px] font-medium text-[#8E929E] uppercase tracking-wider mb-1">
              USD → PKR Rate
            </label>
            <input
              type="number"
              step="0.1"
              min="1"
              max="5000"
              value={pricingRate}
              onChange={(e) => setPricingRate(e.target.value)}
              className="w-24 h-8 px-2.5 text-[12px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
            />
          </div>
          <div>
            <label className="block text-[10.5px] font-medium text-[#8E929E] uppercase tracking-wider mb-1">
              Min Profit (PKR)
            </label>
            <input
              type="number"
              step="1"
              min="0"
              value={targetMinPkr}
              onChange={(e) => setTargetMinPkr(e.target.value)}
              className="w-24 h-8 px-2.5 text-[12px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
            />
          </div>
          <div>
            <label className="block text-[10.5px] font-medium text-[#8E929E] uppercase tracking-wider mb-1">
              Max Profit (PKR)
            </label>
            <input
              type="number"
              step="1"
              min="0"
              value={targetMaxPkr}
              onChange={(e) => setTargetMaxPkr(e.target.value)}
              className="w-24 h-8 px-2.5 text-[12px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
            />
          </div>
          <button
            type="button"
            disabled={savingPricing}
            onClick={handleSavePricing}
            className="h-8 px-3 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px]"
          >
            {savingPricing ? 'Saving…' : 'Save Rate'}
          </button>
        </div>
        <p className="text-[11px] text-[#8E929E]">
          Changes suggestions only. Live pack prices &amp; past orders never overwrite automatically.
        </p>
      </div>

      <div className="px-4 py-3 border-b border-[#22242A] bg-[#0F1013] flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-[320px]">
          <Search className="w-3.5 h-3.5 text-[#8E929E] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search product, category, or SKU..."
            className="w-full h-8 pl-8 pr-8 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8E929E] hover:text-[#F4F4F5]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="h-8 px-2.5 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
        >
          <option value="ALL">All Categories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        <select
          value={modeFilter}
          onChange={(e) => setModeFilter(e.target.value as 'ALL' | 'AUTO' | 'MANUAL')}
          className="h-8 px-2.5 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
        >
          <option value="ALL">All Modes</option>
          <option value="AUTO">Automatic</option>
          <option value="MANUAL">Manual</option>
        </select>

        <select
          value={stockFilter}
          onChange={(e) => setStockFilter(e.target.value as 'ALL' | 'IN_STOCK' | 'OUT')}
          className="h-8 px-2.5 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
        >
          <option value="ALL">All Stock</option>
          <option value="IN_STOCK">In Stock</option>
          <option value="OUT">Out of Stock</option>
        </select>
      </div>

      <div className="overflow-x-auto min-w-0">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[#22242A] text-[11px] font-medium text-[#8E929E]">
              <th className="py-2.5 px-4">Product</th>
              <th className="py-2.5 px-3">Category</th>
              <th className="py-2.5 px-3">Processing</th>
              <th className="py-2.5 px-3 text-right">API Cost ($)</th>
              <th className="py-2.5 px-3 text-right">Cost (PKR)</th>
              <th className="py-2.5 px-3 text-right">Suggested</th>
              <th className="py-2.5 px-3 text-right">Sale (PKR)</th>
              <th className="py-2.5 px-3 text-right">Net Profit</th>
              <th className="py-2.5 px-3">Stock</th>
              <th className="py-2.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#22242A] text-[13px]">
            {loading ? (
              <tr>
                <td colSpan={10} className="py-10 text-center text-[#8E929E]">
                  Loading products...
                </td>
              </tr>
            ) : filteredPackages.length === 0 ? (
              <tr>
                <td colSpan={10} className="py-10 text-center text-[#8E929E]">
                  {packages.length === 0
                    ? 'No products in your store yet. Add items from All Items or click Add Product above.'
                    : 'No products match your search or filters.'}
                </td>
              </tr>
            ) : (
              filteredPackages.map((pkg) => {
                return (
                  <tr key={pkg.id} className="hover:bg-[#1A1C21]">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3">
                        {pkg.imageUrl?.trim() ? (
                          <img
                            src={pkg.imageUrl.trim()}
                            alt={pkg.name}
                            className="w-11 h-8 object-cover rounded-[4px] border border-[#22242A] bg-[#0B0C0E] shrink-0"
                          />
                        ) : (
                          <div className="w-11 h-8 rounded-[4px] border border-[#22242A] bg-[#0B0C0E] flex items-center justify-center shrink-0">
                            <ImageIcon className="w-3.5 h-3.5 text-[#5E626E]" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="font-medium text-[#F4F4F5] truncate max-w-[240px]">
                            {pkg.name}
                          </div>
                          <div className="text-[11px] text-[#8E929E] truncate max-w-[240px]">
                            {pkg.subtitle?.trim() || (pkg.providerRef ? `SKU: ${pkg.providerRef}` : 'Manual product')}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-[12px] text-[#D4D6DC] whitespace-nowrap">
                      {pkg.category}
                    </td>
                    <td className="py-3 px-3 text-[12px] text-[#D4D6DC] whitespace-nowrap">
                      <div>{getRoutingLabel(pkg.routingMode)}</div>
                      {pkg.priceGroupName && pkg.routingMode === 'AUTO_BEST_PRICE' && (
                        <div className="text-[10.5px] text-[#93C5FD] truncate max-w-[150px]">
                          {pkg.priceGroupName}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-[12px] text-[#D4D6DC] whitespace-nowrap">
                      {pkg.apiCostUsd != null ? `$${pkg.apiCostUsd.toFixed(2)}` : '—'}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-[12px] text-[#A1A5B0] whitespace-nowrap">
                      {pkg.convertedCostPkr != null ? `Rs. ${pkg.convertedCostPkr.toFixed(0)}` : '—'}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-[12px] whitespace-nowrap">
                      {pkg.suggestedMinPkr != null && pkg.suggestedMaxPkr != null ? (
                        <div className="inline-flex flex-col items-end gap-0.5">
                          <span className="text-[#93C5FD]">
                            {pkg.suggestedTargetPkr != null &&
                            pkg.profitMarginMode &&
                            pkg.profitMarginMode !== 'GLOBAL_RANGE'
                              ? `Target Rs. ${pkg.suggestedTargetPkr}`
                              : `${pkg.suggestedMinPkr}–${pkg.suggestedMaxPkr}`}
                          </span>
                          <button
                            type="button"
                            disabled={applyingPkgId === pkg.id}
                            onClick={() => handleApplySuggested(pkg)}
                            className="text-[10.5px] font-sans font-medium text-[#60A5FA] hover:text-white hover:underline disabled:opacity-50"
                          >
                            {applyingPkgId === pkg.id
                              ? 'Applying…'
                              : pkg.suggestedTargetPkr != null &&
                                  pkg.profitMarginMode &&
                                  pkg.profitMarginMode !== 'GLOBAL_RANGE'
                                ? 'Apply Target'
                                : 'Apply Suggested'}
                          </button>
                        </div>
                      ) : (
                        <span className="text-[#5E626E]">—</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-[#F4F4F5] whitespace-nowrap">
                      {formatPkr(pkg.price)}
                    </td>
                    <td
                      className={`py-3 px-3 text-right font-mono tabular-nums text-[12px] font-medium whitespace-nowrap ${
                        pkg.currentProfitPkr == null
                          ? 'text-[#5E626E]'
                          : pkg.currentProfitPkr >= 0
                            ? 'text-[#4ADE80]'
                            : 'text-[#FCA5A5]'
                      }`}
                    >
                      {pkg.currentProfitPkr != null
                        ? `${pkg.currentProfitPkr >= 0 ? '+' : ''}Rs. ${pkg.currentProfitPkr.toFixed(0)}`
                        : '—'}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <div className="flex flex-col items-start gap-1">
                        <StatusTag
                          label={pkg.isAvailable ? 'In Stock' : 'Out'}
                          tone={pkg.isAvailable ? 'success' : 'danger'}
                        />
                        {pkg.tempRemoved && (
                          <div className="flex flex-col gap-0.5">
                            <StatusTag label="Temp Off" tone="danger" />
                            {pkg.tempRemovedUntil && (
                              <span className="text-[10px] font-mono text-[#FCA5A5]/80">
                                Until {new Date(pkg.tempRemovedUntil).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                              </span>
                            )}
                          </div>
                        )}
                        {pkg.visibilityMode === 'ADMIN_ONLY_TEMP' && (
                          <StatusTag label="Admin Only" tone="warning" />
                        )}
                        {pkg.autoHiddenByLowBalance && (
                          <StatusTag label="Low Bal Hidden" tone="warning" />
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={deletingId === pkg.id}
                          onClick={() =>
                            togglePackageVisibility(
                              pkg,
                              {
                                visibilityMode:
                                  pkg.visibilityMode === 'ADMIN_ONLY_TEMP'
                                    ? 'PUBLIC'
                                    : 'ADMIN_ONLY_TEMP',
                              },
                              pkg.visibilityMode === 'ADMIN_ONLY_TEMP'
                                ? 'Set Public'
                                : 'Set Admin Only'
                            )
                          }
                          className="h-7 px-2 text-[11px] font-medium rounded-[4px] border border-[#2A2D35] text-[#A1A5B0] hover:text-[#F4F4F5] hover:border-[#3A3E4A] transition-colors"
                          title="Toggle Admin-Only temporary visibility"
                        >
                          {pkg.visibilityMode === 'ADMIN_ONLY_TEMP' ? 'Make Public' : 'Admin Only'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenDirectOrder?.(pkg.id)}
                          title="Open in Direct Order section for this product"
                          className="h-7 px-2.5 text-[11.5px] font-medium rounded-[4px] border border-[#2563EB]/45 text-[#93C5FD] hover:bg-[#2563EB]/15 inline-flex items-center gap-1 transition-colors"
                        >
                          <ShoppingCart className="w-3 h-3" />
                          Order
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(pkg)}
                          className="h-7 px-2.5 text-[11.5px] font-medium rounded-[4px] border border-[#2A2D35] hover:border-[#2563EB] text-[#E4E4E7] hover:text-white inline-flex items-center gap-1.5 transition-colors"
                        >
                          <Pencil className="w-3 h-3" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => openTempModal(pkg)}
                          title={pkg.tempRemoved ? 'Temporarily disabled — click to manage' : 'Quick Temp off/on toggle'}
                          className={`h-7 px-2.5 text-[11.5px] font-medium rounded-[4px] border inline-flex items-center gap-1 transition-colors ${
                            pkg.tempRemoved
                              ? 'border-[#EF4444]/45 bg-[#EF4444]/10 text-[#FCA5A5] hover:bg-[#EF4444]/20'
                              : 'border-[#F59E0B]/40 text-[#FBBF24] hover:bg-[#F59E0B]/10'
                          }`}
                        >
                          <Clock className="w-3 h-3" />
                          Temp
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === pkg.id}
                          onClick={() => handleDelete(pkg)}
                          title="Delete product"
                          className="h-7 px-2 text-[11px] border border-[#EF4444]/35 text-[#F87171] hover:bg-[#EF4444]/10 rounded-[4px]"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* UNIFIED ADD / EDIT PRODUCT MODAL */}
      <ProductFormModal
        open={modalMode !== 'closed'}
        mode={modalMode === 'edit' ? 'edit' : 'add'}
        editingPkg={editingPkg}
        categories={categories}
        priceGroups={priceGroups}
        usdToPkrRate={Number(pricingRate) > 0 ? Number(pricingRate) : 292}
        targetProfitMinPkr={Number(targetMinPkr) >= 0 ? Number(targetMinPkr) : 20}
        targetProfitMaxPkr={Number(targetMaxPkr) >= 0 ? Number(targetMaxPkr) : 30}
        onClose={closeModal}
        onSaved={async (msg) => {
          onNotify('success', msg);
          await loadData();
        }}
        onNotify={onNotify}
      />

      {/* COMPACT QUICK TEMP MODAL */}
      {tempModalPkg && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-3"
          onClick={() => !savingTemp && setTempModalPkg(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[380px] bg-[#131417] border border-[#22242A] rounded-[8px] overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-[#22242A] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-[14px] font-semibold text-[#F4F4F5] truncate">
                  Temp Visibility
                </h3>
                <p className="text-[11.5px] text-[#8E929E] truncate">{tempModalPkg.name}</p>
              </div>
              <button
                type="button"
                disabled={savingTemp}
                onClick={() => setTempModalPkg(null)}
                aria-label="Close temp dialog"
                className="w-7 h-7 rounded-[4px] flex items-center justify-center text-[#8E929E] hover:text-[#F4F4F5] hover:bg-[#1E2026]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-4">
              <label className="flex items-center justify-between gap-3 p-3 rounded-[5px] bg-[#0B0C0E] border border-[#22242A] cursor-pointer">
                <div>
                  <div className="text-[13px] font-medium text-[#F4F4F5]">
                    Temporarily disable on storefront
                  </div>
                  <div className="text-[11px] text-[#8E929E] mt-0.5">
                    Separate from stock &amp; low-balance auto-hide.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={tempToggleValue}
                  onChange={(e) => setTempToggleValue(e.target.checked)}
                  className="w-4 h-4 accent-[#F59E0B] shrink-0"
                />
              </label>

              {tempToggleValue && (
                <>
                  <div>
                    <label className="block text-[11.5px] text-[#A1A5B0] mb-1">
                      Reason / Note (optional)
                    </label>
                    <input
                      type="text"
                      maxLength={160}
                      value={tempReason}
                      onChange={(e) => setTempReason(e.target.value)}
                      placeholder="e.g. Supplier maintenance"
                      className="w-full h-9 px-3 text-[12.5px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>

                  <div>
                    <label className="block text-[11.5px] text-[#A1A5B0] mb-1.5">
                      Auto re-enable after
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {([
                        { label: 'Indefinite', mins: null },
                        { label: '30 min', mins: 30 },
                        { label: '1 hr', mins: 60 },
                        { label: '2 hr', mins: 120 },
                        { label: '6 hr', mins: 360 },
                        { label: '24 hr', mins: 1440 },
                      ] as Array<{ label: string; mins: number | null }>).map((opt) => (
                        <button
                          key={opt.label}
                          type="button"
                          onClick={() => setTempDurationMinutes(opt.mins)}
                          className={`h-7 px-2.5 text-[11px] font-medium rounded-[4px] border transition-colors ${
                            tempDurationMinutes === opt.mins
                              ? 'border-[#F59E0B] bg-[#F59E0B]/15 text-[#FBBF24]'
                              : 'border-[#22242A] bg-[#0B0C0E] text-[#A1A5B0] hover:text-[#F4F4F5]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {tempModalPkg.autoHiddenByLowBalance && (
                <p className="text-[11px] text-[#FBBF24] bg-[#F59E0B]/10 border border-[#F59E0B]/30 rounded-[4px] px-2.5 py-2">
                  This item is also auto-hidden due to low supplier balance. Balance recovery will not clear your manual Temp setting.
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={savingTemp}
                  onClick={() => setTempModalPkg(null)}
                  className="h-8 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingTemp}
                  onClick={() => void saveTempModal()}
                  className={`h-8 px-3.5 text-[12px] font-medium rounded-[4px] text-white disabled:opacity-50 ${
                    tempToggleValue
                      ? 'bg-[#D97706] hover:bg-[#B45309]'
                      : 'bg-[#16A34A] hover:bg-[#15803D]'
                  }`}
                >
                  {savingTemp ? 'Saving…' : tempToggleValue ? 'Save Temp Off' : 'Enable on Store'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {archivePromptPkg && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setArchivePromptPkg(null)}
        >
          <div
            className="w-full max-w-[400px] bg-[#131417] border border-[#22242A] rounded-[8px] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#22242A] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-[14px] font-semibold text-[#F4F4F5] truncate">
                  Product Has Active Orders
                </h3>
                <p className="text-[11px] text-[#8E929E] truncate">{archivePromptPkg.pkg.name}</p>
              </div>
              <button
                type="button"
                onClick={() => setArchivePromptPkg(null)}
                aria-label="Close archive prompt"
                className="w-7 h-7 rounded-[4px] flex items-center justify-center text-[#8E929E] hover:text-[#F4F4F5] hover:bg-[#1E2026]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-4">
              <p className="text-[12.5px] text-[#D4D4D8] leading-relaxed">
                {archivePromptPkg.message}
              </p>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={deletingId === archivePromptPkg.pkg.id}
                  onClick={() => setArchivePromptPkg(null)}
                  className="h-8 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deletingId === archivePromptPkg.pkg.id}
                  onClick={() => void handleDelete(archivePromptPkg.pkg, true)}
                  className="h-8 px-3.5 text-[12px] font-medium rounded-[4px] bg-[#D97706] hover:bg-[#B45309] text-white disabled:opacity-50"
                >
                  {deletingId === archivePromptPkg.pkg.id ? 'Archiving…' : 'Hide & Archive Instead'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
