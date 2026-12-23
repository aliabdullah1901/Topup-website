import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ImageIcon,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { apiFetch, ApiError, formatUsd } from '../../lib/api';
import type {
  AdminCategory,
  AdminPackage,
  PriceGroupItem,
  PriceGroupRecord,
  ProviderCode,
  RoutingMode,
  SyncedProviderItem,
} from '../../types/portal';
import { StatusTag } from '../StatusTag';

interface AdminCatalogSyncProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

type StockFilter = 'ALL' | 'IN_STOCK' | 'OUT_OF_STOCK';
type SortOption = 'DEFAULT' | 'PRICE_ASC' | 'PRICE_DESC' | 'NAME_ASC';
type InnerTab = 'ITEMS' | 'GROUPS';

function providerLabel(p: ProviderCode): string {
  if (p === 'RAGNER') return 'Ragner';
  if (p === 'TH_GAMER') return 'TH Gamers';
  return 'GORIB';
}

function itemKey(provider: ProviderCode, sku: string): string {
  return `${provider}:${sku}`;
}

function numericUsdValue(cents: number, exact?: string): number {
  if (exact) {
    const parsed = Number(exact);
    if (Number.isFinite(parsed)) return parsed;
  }
  return cents / 100;
}

function formatPriceDelta(item: PriceGroupItem): {
  kind: 'UNCHANGED' | 'UP' | 'DOWN';
  label: string;
} {
  if (!item.lastChangedAt || item.previousCostUsd === null) {
    return { kind: 'UNCHANGED', label: 'Unchanged' };
  }
  const prev = numericUsdValue(item.previousCostUsd, item.previousExactUsd);
  const curr = numericUsdValue(item.lastCostUsd, item.lastExactUsd);
  const diff = curr - prev;
  if (Math.abs(diff) < 1e-8) {
    return { kind: 'UNCHANGED', label: 'Unchanged' };
  }
  const absStr = Math.abs(diff).toFixed(Math.abs(diff) < 0.01 ? 4 : 2);
  if (diff > 0) {
    return { kind: 'UP', label: `+$${absStr}` };
  }
  return { kind: 'DOWN', label: `-$${absStr}` };
}

function formatShortTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function AdminCatalogSync({ onNotify }: AdminCatalogSyncProps) {
  const [innerTab, setInnerTab] = useState<InnerTab>('ITEMS');
  const [providerFilter, setProviderFilter] = useState<'ALL' | ProviderCode>('ALL');
  const [stockFilter, setStockFilter] = useState<StockFilter>('ALL');
  const [sortBy, setSortBy] = useState<SortOption>('DEFAULT');
  const [searchQuery, setSearchQuery] = useState('');

  const [syncedItems, setSyncedItems] = useState<SyncedProviderItem[]>([]);
  const [syncStatus, setSyncStatus] = useState<
    Array<{ provider: string; last_sync_at: string | null; last_success_at: string | null; item_count: number; last_error: string | null }>
  >([]);
  const [categories, setCategories] = useState<AdminCategory[]>([]);
  const [packages, setPackages] = useState<AdminPackage[]>([]);
  const [priceGroups, setPriceGroups] = useState<PriceGroupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  // Selection for Price Groups
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [showCreateGroupModal, setShowCreateGroupModal] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [savingGroup, setSavingGroup] = useState(false);
  const [deletingGroupId, setDeletingGroupId] = useState<string | null>(null);

  // Assign single supplier from comparison group modal
  const [applyGroup, setApplyGroup] = useState<PriceGroupRecord | null>(null);
  const [applySupplierItem, setApplySupplierItem] = useState<PriceGroupItem | null>(null);
  const [applyMode, setApplyMode] = useState<'NEW' | 'EXISTING'>('NEW');
  const [applyTargetPkgId, setApplyTargetPkgId] = useState('');
  const [applyName, setApplyName] = useState('');
  const [applySubtitle, setApplySubtitle] = useState('');
  const [applyCatId, setApplyCatId] = useState('');
  const [applyPricePkr, setApplyPricePkr] = useState('');
  const [applyMinMarginPkr, setApplyMinMarginPkr] = useState('0');
  const [applyImageUrl, setApplyImageUrl] = useState('');
  const [applyAllowBulkIds, setApplyAllowBulkIds] = useState(false);
  const [applyEnableNameVerify, setApplyEnableNameVerify] = useState(true);
  const [applyingGroup, setApplyingGroup] = useState(false);
  const [uploadingApplyImg, setUploadingApplyImg] = useState(false);

  // Single-item Publish modal
  const [publishItem, setPublishItem] = useState<SyncedProviderItem | null>(null);
  const [pubName, setPubName] = useState('');
  const [pubSubtitle, setPubSubtitle] = useState('');
  const [pubCatId, setPubCatId] = useState('');
  const [pubPricePkr, setPubPricePkr] = useState('');
  const [pubImageUrl, setPubImageUrl] = useState('');
  const [pubRouting, setPubRouting] = useState<RoutingMode>('AUTO_PROVIDER');
  const [pubPriceGroupId, setPubPriceGroupId] = useState('');
  const [pubPreferredProvider, setPubPreferredProvider] = useState<ProviderCode>('RAGNER');
  const [pubMinMarginPkr, setPubMinMarginPkr] = useState('0');
  const [pubAllowBulkIds, setPubAllowBulkIds] = useState(false);
  const [pubEnableNameVerify, setPubEnableNameVerify] = useState(true);
  const [uploadingImg, setUploadingImg] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [catRes, catalogRes, groupRes, pkgRes] = await Promise.all([
        apiFetch<{ categories: AdminCategory[] }>('/api/v1/admin/categories'),
        apiFetch<{ items: SyncedProviderItem[]; syncStatus: any[] }>('/api/v1/admin/providers/catalog'),
        apiFetch<{ groups: PriceGroupRecord[] }>('/api/v1/admin/price-groups'),
        apiFetch<{ packages: AdminPackage[] }>('/api/v1/admin/packages'),
      ]);
      setCategories(catRes.categories);
      setSyncedItems(catalogRes.items);
      setSyncStatus(catalogRes.syncStatus || []);
      setPriceGroups(groupRes.groups || []);
      setPackages(pkgRes.packages || []);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to load supplier items.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleSyncNow() {
    setSyncing(true);
    try {
      const res = await apiFetch<{
        results: Array<{ provider: string; ok: boolean; count: number; error?: string }>;
      }>('/api/v1/admin/providers/sync', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const summary = res.results
        .map((r) => `${r.provider}: ${r.ok ? `${r.count} PUBG items` : r.error || 'unavailable'}`)
        .join(' · ');
      onNotify('success', `Sync finished — ${summary}`);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Sync failed.');
    } finally {
      setSyncing(false);
    }
  }

  function openPublishModal(item: SyncedProviderItem) {
    setPublishItem(item);
    setPubName(item.title);
    setPubSubtitle('');
    setPubCatId(categories[0]?.id || '');
    setPubPricePkr('');
    setPubImageUrl('');
    setPubRouting('AUTO_PROVIDER');
    setPubPriceGroupId('');
    setPubPreferredProvider(item.provider);
    setPubMinMarginPkr('0');
    setPubAllowBulkIds(false);
    setPubEnableNameVerify(true);
  }

  function uploadProductImage(
    e: ChangeEvent<HTMLInputElement>,
    onUrl: (url: string) => void,
    setBusy: (busy: boolean) => void
  ) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      onNotify('error', 'Upload a PNG, JPG, WebP, or GIF image.');
      return;
    }
    if (file.size > 2_500_000) {
      onNotify('error', 'Image must be smaller than 2.5 MB.');
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result !== 'string') return;
      setBusy(true);
      try {
        const res = await apiFetch<{ url: string }>('/api/v1/admin/upload-image', {
          method: 'POST',
          body: JSON.stringify({
            dataUrl: reader.result,
            fileName: file.name.replace(/\.[^.]+$/, ''),
            folder: '/topupstore/products',
          }),
        });
        onUrl(res.url);
        onNotify('success', 'Image uploaded to ImageKit.');
      } catch (err) {
        onNotify('error', err instanceof ApiError ? err.message : 'Image upload failed.');
      } finally {
        setBusy(false);
      }
    };
    reader.readAsDataURL(file);
  }

  async function handlePublishSubmit(e: FormEvent) {
    e.preventDefault();
    if (!publishItem) return;
    if (!pubCatId) {
      onNotify('error', 'Create at least one category in the Categories tab first.');
      return;
    }
    const priceMinor = Math.round(Number(pubPricePkr) * 100);
    const marginMinor = Math.max(0, Math.round(Number(pubMinMarginPkr || '0') * 100));
    if (!Number.isFinite(priceMinor) || priceMinor <= 0) {
      onNotify('error', 'Enter a valid selling price in PKR.');
      return;
    }

    setPublishing(true);
    try {
      const pubRes = await apiFetch<{ packageId?: string }>('/api/v1/admin/catalog/publish', {
        method: 'POST',
        body: JSON.stringify({
          provider: publishItem.provider,
          externalSkuOrPid: publishItem.externalSkuOrPid,
          name: pubName.trim(),
          subtitle: pubSubtitle.trim(),
          categoryId: pubCatId,
          price: priceMinor,
          imageUrl: pubImageUrl.trim(),
          routingMode: pubRouting,
          priceGroupId: pubRouting === 'AUTO_BEST_PRICE' ? (pubPriceGroupId || null) : null,
          preferredProvider: pubRouting === 'AUTO_PROVIDER' ? pubPreferredProvider : publishItem.provider,
          minMarginCents: marginMinor,
          allowBulkIds: pubAllowBulkIds,
          enableNameVerification: pubEnableNameVerify,
          isAvailable: true,
        }),
      });
      if (pubRouting === 'AUTO_BEST_PRICE' && pubPriceGroupId && pubRes.packageId) {
        await apiFetch(`/api/v1/admin/price-groups/${pubPriceGroupId}/apply-best-price`, {
          method: 'POST',
          body: JSON.stringify({ mode: 'EXISTING', packageId: pubRes.packageId }),
        });
      }
      setPublishItem(null);
      onNotify('success', `Added "${pubName.trim()}" to your store.`);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Could not add item to store.');
    } finally {
      setPublishing(false);
    }
  }

  const filteredSynced = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = syncedItems.filter((item) => {
      if (providerFilter !== 'ALL' && item.provider !== providerFilter) return false;
      if (stockFilter === 'IN_STOCK' && !item.inStock) return false;
      if (stockFilter === 'OUT_OF_STOCK' && item.inStock) return false;
      if (q) {
        return (
          item.title.toLowerCase().includes(q) ||
          item.externalSkuOrPid.toLowerCase().includes(q) ||
          item.categorySlug.toLowerCase().includes(q) ||
          providerLabel(item.provider).toLowerCase().includes(q)
        );
      }
      return true;
    });

    if (sortBy === 'PRICE_ASC') {
      return [...list].sort(
        (a, b) =>
          numericUsdValue(a.effectiveCostUsd, a.costExactUsd) -
          numericUsdValue(b.effectiveCostUsd, b.costExactUsd)
      );
    }
    if (sortBy === 'PRICE_DESC') {
      return [...list].sort(
        (a, b) =>
          numericUsdValue(b.effectiveCostUsd, b.costExactUsd) -
          numericUsdValue(a.effectiveCostUsd, a.costExactUsd)
      );
    }
    if (sortBy === 'NAME_ASC') {
      return [...list].sort((a, b) => a.title.localeCompare(b.title));
    }
    return list;
  }, [syncedItems, providerFilter, stockFilter, searchQuery, sortBy]);

  const syncedByKey = useMemo(() => {
    const map = new Map<string, SyncedProviderItem>();
    for (const item of syncedItems) {
      map.set(itemKey(item.provider, item.externalSkuOrPid), item);
    }
    return map;
  }, [syncedItems]);

  const selectedItems = useMemo(
    () =>
      selectedKeys
        .map((k) => syncedByKey.get(k))
        .filter((x): x is SyncedProviderItem => Boolean(x))
        .sort(
          (a, b) =>
            numericUsdValue(a.effectiveCostUsd, a.costExactUsd) -
            numericUsdValue(b.effectiveCostUsd, b.costExactUsd)
        ),
    [selectedKeys, syncedByKey]
  );

  const selectedKeySet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const allFilteredSelected =
    filteredSynced.length > 0 &&
    filteredSynced.every((it) => selectedKeySet.has(itemKey(it.provider, it.externalSkuOrPid)));

  function toggleRowSelection(item: SyncedProviderItem) {
    const key = itemKey(item.provider, item.externalSkuOrPid);
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  }

  function toggleSelectAllFiltered() {
    const filteredKeys = filteredSynced.map((it) => itemKey(it.provider, it.externalSkuOrPid));
    if (allFilteredSelected) {
      const drop = new Set(filteredKeys);
      setSelectedKeys((prev) => prev.filter((k) => !drop.has(k)));
    } else {
      setSelectedKeys((prev) => Array.from(new Set([...prev, ...filteredKeys])));
    }
  }

  function openCreateGroupModal() {
    if (selectedItems.length === 0) return;
    setNewGroupName(selectedItems[0].title);
    setShowCreateGroupModal(true);
  }

  async function handleCreateGroupSubmit(e: FormEvent) {
    e.preventDefault();
    if (!newGroupName.trim() || selectedItems.length === 0) return;
    setSavingGroup(true);
    try {
      await apiFetch('/api/v1/admin/price-groups', {
        method: 'POST',
        body: JSON.stringify({
          name: newGroupName.trim(),
          items: selectedItems.map((it) => ({
            provider: it.provider,
            externalSkuOrPid: it.externalSkuOrPid,
          })),
        }),
      });
      setShowCreateGroupModal(false);
      setSelectedKeys([]);
      setNewGroupName('');
      onNotify('success', `Saved price group "${newGroupName.trim()}".`);
      await loadAll();
      setInnerTab('GROUPS');
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to create price group.');
    } finally {
      setSavingGroup(false);
    }
  }

  async function handleDeleteGroup(group: PriceGroupRecord) {
    setDeletingGroupId(group.id);
    try {
      await apiFetch(`/api/v1/admin/price-groups/${group.id}`, { method: 'DELETE' });
      onNotify('success', `Deleted price group "${group.name}".`);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Could not delete group.');
    } finally {
      setDeletingGroupId(null);
    }
  }

  function openAssignSupplierModal(group: PriceGroupRecord, item: PriceGroupItem) {
    setApplyGroup(group);
    setApplySupplierItem(item);
    if (group.linkedPackageId && packages.some((p) => p.id === group.linkedPackageId)) {
      setApplyMode('EXISTING');
      setApplyTargetPkgId(group.linkedPackageId);
    } else if (packages.length > 0) {
      setApplyMode('EXISTING');
      setApplyTargetPkgId(packages[0].id);
    } else {
      setApplyMode('NEW');
      setApplyTargetPkgId('');
    }
    setApplyName(group.name || item.title);
    setApplySubtitle('');
    setApplyCatId(categories[0]?.id || '');
    setApplyPricePkr('');
    setApplyMinMarginPkr('0');
    setApplyImageUrl('');
    setApplyAllowBulkIds(false);
    setApplyEnableNameVerify(true);
  }

  async function handleApplyGroupSubmit(e: FormEvent) {
    e.preventDefault();
    if (!applyGroup || !applySupplierItem) return;

    let body: Record<string, unknown>;
    if (applyMode === 'EXISTING') {
      if (!applyTargetPkgId) {
        onNotify('error', 'Select an existing store product.');
        return;
      }
      body = {
        mode: 'EXISTING',
        provider: applySupplierItem.provider,
        externalSkuOrPid: applySupplierItem.externalSkuOrPid,
        packageId: applyTargetPkgId,
      };
    } else {
      if (!applyCatId) {
        onNotify('error', 'Create at least one category in the Categories tab first.');
        return;
      }
      const priceMinor = Math.round(Number(applyPricePkr) * 100);
      const marginMinor = Math.max(0, Math.round(Number(applyMinMarginPkr || '0') * 100));
      if (!Number.isFinite(priceMinor) || priceMinor <= 0) {
        onNotify('error', 'Enter a valid selling price in PKR.');
        return;
      }
      body = {
        mode: 'NEW',
        provider: applySupplierItem.provider,
        externalSkuOrPid: applySupplierItem.externalSkuOrPid,
        name: applyName.trim(),
        categoryId: applyCatId,
        price: priceMinor,
        subtitle: applySubtitle.trim(),
        imageUrl: applyImageUrl.trim(),
        minMarginCents: marginMinor,
        allowBulkIds: applyAllowBulkIds,
        enableNameVerification: applyEnableNameVerify,
        isAvailable: true,
      };
    }

    setApplyingGroup(true);
    try {
      await apiFetch(`/api/v1/admin/price-groups/${applyGroup.id}/assign-supplier`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      const chosenLabel = providerLabel(applySupplierItem.provider);
      setApplyGroup(null);
      setApplySupplierItem(null);
      onNotify(
        'success',
        applyMode === 'EXISTING'
          ? `Assigned ${chosenLabel} (${applySupplierItem.externalSkuOrPid}) to the selected product.`
          : `Created store product using ${chosenLabel} (${applySupplierItem.externalSkuOrPid}).`
      );
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Could not assign supplier.');
    } finally {
      setApplyingGroup(false);
    }
  }

  const statusLine = (['RAGNER', 'TH_GAMER', 'GORIB'] as ProviderCode[])
    .map((code) => {
      const st = syncStatus.find((s) => s.provider === code);
      const count = st?.item_count ?? 0;
      return `${providerLabel(code)}: ${st?.last_error ? 'Error' : count}`;
    })
    .join(' · ');

  return (
    <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
      <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setInnerTab('ITEMS')}
              className={`h-7 px-2.5 text-[12px] font-medium rounded-[4px] border ${
                innerTab === 'ITEMS'
                  ? 'bg-[#2563EB]/15 border-[#2563EB]/50 text-[#93C5FD]'
                  : 'bg-transparent border-[#22242A] text-[#A1A5B0] hover:text-[#F4F4F5]'
              }`}
            >
              All Items ({filteredSynced.length})
            </button>
            <button
              type="button"
              onClick={() => setInnerTab('GROUPS')}
              className={`h-7 px-2.5 text-[12px] font-medium rounded-[4px] border inline-flex items-center gap-1.5 ${
                innerTab === 'GROUPS'
                  ? 'bg-[#2563EB]/15 border-[#2563EB]/50 text-[#93C5FD]'
                  : 'bg-transparent border-[#22242A] text-[#A1A5B0] hover:text-[#F4F4F5]'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              Price Groups ({priceGroups.length})
            </button>
          </div>
          <p className="text-[12px] text-[#8E929E] mt-1.5 font-mono tabular-nums">
            {statusLine} · Costs in exact USD
          </p>
        </div>
        <button
          type="button"
          disabled={syncing}
          onClick={handleSyncNow}
          className="h-8 px-3 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px] flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
          {syncing ? 'Syncing...' : innerTab === 'GROUPS' ? 'Sync & Check Prices' : 'Fetch PUBG Items'}
        </button>
      </div>

      {innerTab === 'ITEMS' ? (
        <>
          <div className="px-4 py-3 border-b border-[#22242A] bg-[#0F1013] flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px] max-w-[320px]">
              <Search className="w-3.5 h-3.5 text-[#8E929E] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search PUBG item, SKU, or supplier..."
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
              value={providerFilter}
              onChange={(e) => setProviderFilter(e.target.value as 'ALL' | ProviderCode)}
              className="h-8 px-2.5 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
            >
              <option value="ALL">All Suppliers</option>
              <option value="RAGNER">Ragner</option>
              <option value="TH_GAMER">TH Gamers</option>
              <option value="GORIB">GORIB</option>
            </select>

            <select
              value={stockFilter}
              onChange={(e) => setStockFilter(e.target.value as StockFilter)}
              className="h-8 px-2.5 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
            >
              <option value="ALL">All Stock</option>
              <option value="IN_STOCK">In Stock Only</option>
              <option value="OUT_OF_STOCK">Out of Stock</option>
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              aria-label="Sort items"
              className="h-8 px-2.5 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
            >
              <option value="DEFAULT">Sort: Default</option>
              <option value="PRICE_ASC">Price: Low to High</option>
              <option value="PRICE_DESC">Price: High to Low</option>
              <option value="NAME_ASC">Name: A to Z</option>
            </select>
          </div>

          {selectedKeys.length > 0 && (
            <div className="px-4 py-2.5 border-b border-[#22242A] bg-[#2563EB]/10 flex flex-wrap items-center justify-between gap-2">
              <div className="text-[12px] text-[#93C5FD] font-medium">
                {selectedKeys.length} item{selectedKeys.length === 1 ? '' : 's'} selected
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedKeys([])}
                  className="h-7 px-2.5 text-[11px] text-[#A1A5B0] border border-[#22242A] bg-[#131417] rounded-[4px] hover:text-[#F4F4F5]"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={openCreateGroupModal}
                  className="h-7 px-3 text-[11px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] inline-flex items-center gap-1"
                >
                  <Layers className="w-3 h-3" />
                  Create Price Group
                </button>
              </div>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#22242A] text-[11px] font-medium text-[#8E929E]">
                  <th className="py-2.5 pl-4 pr-2 w-10">
                    <input
                      type="checkbox"
                      checked={allFilteredSelected}
                      onChange={toggleSelectAllFiltered}
                      aria-label="Select all filtered items"
                      className="accent-[#2563EB] cursor-pointer"
                    />
                  </th>
                  <th className="py-2.5 px-3">Item Name</th>
                  <th className="py-2.5 px-3">Supplier</th>
                  <th className="py-2.5 px-3">Stock</th>
                  <th className="py-2.5 px-3 text-right">Cost Price (USD)</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#22242A] text-[13px]">
                {loading ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-[#8E929E]">
                      Loading PUBG items...
                    </td>
                  </tr>
                ) : filteredSynced.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-[#8E929E]">
                      {syncedItems.length === 0
                        ? 'No PUBG items fetched yet. Click "Fetch PUBG Items" to sync from your suppliers.'
                        : 'No items match your current search or filters.'}
                    </td>
                  </tr>
                ) : (
                  filteredSynced.map((item) => {
                    const key = itemKey(item.provider, item.externalSkuOrPid);
                    const checked = selectedKeySet.has(key);
                    return (
                      <tr
                        key={item.id}
                        className={checked ? 'bg-[#2563EB]/5 hover:bg-[#2563EB]/10' : 'hover:bg-[#1A1C21]'}
                      >
                        <td className="py-2.5 pl-4 pr-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleRowSelection(item)}
                            aria-label={`Select ${item.title}`}
                            className="accent-[#2563EB] cursor-pointer"
                          />
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-[#F4F4F5]">{item.title}</div>
                          <div className="text-[11px] font-mono text-[#8E929E]">{item.externalSkuOrPid}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          <StatusTag label={providerLabel(item.provider)} tone="accent" />
                        </td>
                        <td className="py-2.5 px-3">
                          <StatusTag
                            label={
                              item.inStock
                                ? item.stockCount !== null
                                  ? `${item.stockCount} in stock`
                                  : 'In stock'
                                : 'Out of stock'
                            }
                            tone={item.inStock ? 'success' : 'danger'}
                          />
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-[#F4F4F5]">
                          {formatUsd(item.effectiveCostUsd, item.costExactUsd)}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => openPublishModal(item)}
                            className="h-7 px-2.5 text-[11px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            <Plus className="w-3 h-3" />
                            Add to Store
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="p-4 space-y-4">
          {loading ? (
            <div className="py-10 text-center text-[13px] text-[#8E929E]">Loading price groups...</div>
          ) : priceGroups.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <div className="text-[13px] text-[#F4F4F5] font-medium">No price groups yet</div>
              <p className="text-[12px] text-[#8E929E] max-w-[420px] mx-auto">
                Switch to <span className="text-[#F4F4F5]">All Items</span>, check 2 or more supplier items for the same pack, and click <span className="text-[#F4F4F5]">Create Price Group</span> to track price changes and route orders to the cheapest supplier.
              </p>
              <button
                type="button"
                onClick={() => setInnerTab('ITEMS')}
                className="h-8 px-3 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px]"
              >
                Browse All Items
              </button>
            </div>
          ) : (
            priceGroups.map((group) => {
              const sortedItems = [...group.items].sort((a, b) => {
                if (a.inStock !== b.inStock) return a.inStock ? -1 : 1;
                return numericUsdValue(a.lastCostUsd, a.lastExactUsd) - numericUsdValue(b.lastCostUsd, b.lastExactUsd);
              });
              const cheapestKey =
                sortedItems.length > 0
                  ? itemKey(sortedItems[0].provider, sortedItems[0].externalSkuOrPid)
                  : null;

              return (
                <div
                  key={group.id}
                  className="bg-[#0F1013] border border-[#22242A] rounded-[6px] overflow-hidden"
                >
                  <div className="px-4 py-3 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[13px] font-semibold text-[#F4F4F5]">{group.name}</h3>
                        <span className="text-[11px] font-mono text-[#8E929E]">
                          {group.items.length} item{group.items.length === 1 ? '' : 's'}
                        </span>
                        {group.updatedCount > 0 && (
                          <StatusTag label={`${group.updatedCount} price updated`} tone="warning" />
                        )}
                        <StatusTag label="Price Comparison Only" tone="neutral" />
                      </div>
                      {group.cheapestProvider && group.cheapestCostUsd !== null && (
                        <div className="text-[11px] text-[#8E929E] mt-0.5 font-mono tabular-nums">
                          Lowest: {providerLabel(group.cheapestProvider)} at{' '}
                          <span className="text-[#4ADE80]">
                            {formatUsd(group.cheapestCostUsd, group.cheapestExactUsd)}
                          </span>
                          {group.updatedAt ? ` · Checked ${formatShortTime(group.updatedAt)}` : ''}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={deletingGroupId === group.id}
                        onClick={() => handleDeleteGroup(group)}
                        className="h-7 px-2.5 text-[11px] text-[#A1A5B0] hover:text-[#F87171] hover:border-[#EF4444]/40 border border-[#22242A] rounded-[4px] inline-flex items-center gap-1"
                        aria-label={`Delete ${group.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{deletingGroupId === group.id ? 'Deleting...' : 'Delete Group'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#22242A] text-[11px] font-medium text-[#8E929E]">
                          <th className="py-2 px-4">Item</th>
                          <th className="py-2 px-3">Supplier</th>
                          <th className="py-2 px-3">Stock</th>
                          <th className="py-2 px-3 text-right">Previous (USD)</th>
                          <th className="py-2 px-3 text-right">Current (USD)</th>
                          <th className="py-2 px-3 text-right">Price Status</th>
                          <th className="py-2 px-4 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#22242A] text-[12px]">
                        {sortedItems.map((it) => {
                          const k = itemKey(it.provider, it.externalSkuOrPid);
                          const isCheapest = k === cheapestKey && it.inStock;
                          const delta = formatPriceDelta(it);
                          return (
                            <tr key={k} className={isCheapest ? 'bg-[#10B981]/5' : ''}>
                              <td className="py-2 px-4">
                                <div className="flex items-center gap-2">
                                  <span className="font-medium text-[#F4F4F5]">{it.title}</span>
                                  {isCheapest && <StatusTag label="Cheapest" tone="success" />}
                                </div>
                                <div className="text-[11px] font-mono text-[#8E929E]">{it.externalSkuOrPid}</div>
                              </td>
                              <td className="py-2 px-3">
                                <StatusTag label={providerLabel(it.provider)} tone="accent" />
                              </td>
                              <td className="py-2 px-3">
                                <StatusTag
                                  label={
                                    it.inStock
                                      ? it.stockCount !== null
                                        ? `${it.stockCount} in stock`
                                        : 'In stock'
                                      : 'Out of stock'
                                  }
                                  tone={it.inStock ? 'success' : 'danger'}
                                />
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums text-[#8E929E]">
                                {it.previousCostUsd !== null
                                  ? formatUsd(it.previousCostUsd, it.previousExactUsd)
                                  : '—'}
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums font-medium text-[#F4F4F5]">
                                {formatUsd(it.lastCostUsd, it.lastExactUsd)}
                              </td>
                              <td className="py-2 px-3 text-right">
                                {delta.kind === 'UNCHANGED' ? (
                                  <span className="text-[11px] text-[#8E929E]">Unchanged</span>
                                ) : delta.kind === 'UP' ? (
                                  <div className="inline-flex flex-col items-end">
                                    <span className="inline-flex items-center gap-0.5 font-mono text-[11px] font-medium text-[#F87171]">
                                      <ArrowUp className="w-3 h-3" />
                                      {delta.label}
                                    </span>
                                    <span className="text-[10px] text-[#8E929E]">
                                      {formatShortTime(it.lastChangedAt)}
                                    </span>
                                  </div>
                                ) : (
                                  <div className="inline-flex flex-col items-end">
                                    <span className="inline-flex items-center gap-0.5 font-mono text-[11px] font-medium text-[#4ADE80]">
                                      <ArrowDown className="w-3 h-3" />
                                      {delta.label}
                                    </span>
                                    <span className="text-[10px] text-[#8E929E]">
                                      {formatShortTime(it.lastChangedAt)}
                                    </span>
                                  </div>
                                )}
                              </td>
                              <td className="py-2 px-4 text-right">
                                <button
                                  type="button"
                                  onClick={() => openAssignSupplierModal(group, it)}
                                  className="h-7 px-2.5 text-[11px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] inline-flex items-center gap-1 whitespace-nowrap"
                                >
                                  <Zap className="w-3 h-3" />
                                  Use Supplier
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Create Price Group Modal */}
      {showCreateGroupModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-[480px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-2 mb-4">
              <div>
                <h3 className="text-[14px] font-semibold text-[#F4F4F5]">Create Price Group</h3>
                <p className="text-[12px] text-[#8E929E] mt-0.5">
                  Compare these supplier items across syncs and detect price updates.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateGroupModal(false)}
                className="text-[#8E929E] hover:text-[#F4F4F5]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateGroupSubmit} className="space-y-3">
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Group Name</label>
                <input
                  type="text"
                  required
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder="e.g. PUBG 60 UC Comparison"
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
              </div>

              <div className="border border-[#22242A] rounded-[4px] overflow-hidden">
                <div className="px-3 py-1.5 bg-[#0F1013] border-b border-[#22242A] text-[11px] font-medium text-[#8E929E]">
                  Selected Items ({selectedItems.length}) — Sorted Lowest First
                </div>
                <div className="divide-y divide-[#22242A] max-h-[220px] overflow-y-auto">
                  {selectedItems.map((it, idx) => (
                    <div key={itemKey(it.provider, it.externalSkuOrPid)} className="px-3 py-2 flex items-center justify-between gap-2 text-[12px]">
                      <div className="min-w-0">
                        <div className="text-[#F4F4F5] truncate">{it.title}</div>
                        <div className="text-[11px] text-[#8E929E] font-mono">
                          {providerLabel(it.provider)} · {it.externalSkuOrPid}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono tabular-nums text-[#F4F4F5]">
                          {formatUsd(it.effectiveCostUsd, it.costExactUsd)}
                        </div>
                        {idx === 0 && <div className="text-[10px] text-[#4ADE80]">Cheapest</div>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateGroupModal(false)}
                  className="h-8 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingGroup || selectedItems.length === 0}
                  className="h-8 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] disabled:opacity-50"
                >
                  {savingGroup ? 'Saving...' : 'Save Price Group'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign Single Supplier from Comparison Group Modal */}
      {applyGroup && applySupplierItem && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-[460px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-2 mb-4">
              <div>
                <h3 className="text-[14px] font-semibold text-[#F4F4F5]">Use Supplier for Product</h3>
                <p className="text-[12px] text-[#8E929E] mt-0.5 font-mono">
                  {providerLabel(applySupplierItem.provider)} · {applySupplierItem.externalSkuOrPid} ·{' '}
                  {formatUsd(applySupplierItem.lastCostUsd, applySupplierItem.lastExactUsd)}
                </p>
                <p className="text-[11px] text-[#A1A5B0] mt-1">
                  Assigns only this single supplier (no automatic fallback or switching).
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setApplyGroup(null);
                  setApplySupplierItem(null);
                }}
                className="text-[#8E929E] hover:text-[#F4F4F5]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 mb-4">
              <button
                type="button"
                onClick={() => setApplyMode('NEW')}
                className={`h-8 text-[12px] font-medium rounded-[4px] border ${
                  applyMode === 'NEW'
                    ? 'bg-[#2563EB]/15 border-[#2563EB]/50 text-[#93C5FD]'
                    : 'bg-[#0B0C0E] border-[#22242A] text-[#A1A5B0]'
                }`}
              >
                New Store Product
              </button>
              <button
                type="button"
                onClick={() => setApplyMode('EXISTING')}
                className={`h-8 text-[12px] font-medium rounded-[4px] border ${
                  applyMode === 'EXISTING'
                    ? 'bg-[#2563EB]/15 border-[#2563EB]/50 text-[#93C5FD]'
                    : 'bg-[#0B0C0E] border-[#22242A] text-[#A1A5B0]'
                }`}
              >
                Existing Product
              </button>
            </div>

            <form onSubmit={handleApplyGroupSubmit} className="space-y-3">
              {applyMode === 'EXISTING' ? (
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Store Product</label>
                  <select
                    required
                    value={applyTargetPkgId}
                    onChange={(e) => setApplyTargetPkgId(e.target.value)}
                    className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  >
                    {packages.length === 0 && <option value="">No store products yet</option>}
                    {packages.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.category})
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-[#8E929E] mt-1.5">
                    Sets this product to use only {providerLabel(applySupplierItem.provider)} ({applySupplierItem.externalSkuOrPid}).
                  </p>
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">Display Name</label>
                    <input
                      type="text"
                      required
                      value={applyName}
                      onChange={(e) => setApplyName(e.target.value)}
                      className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">Subtitle / Short Description (Optional)</label>
                    <input
                      type="text"
                      maxLength={180}
                      value={applySubtitle}
                      onChange={(e) => setApplySubtitle(e.target.value)}
                      placeholder="e.g. Global UID · Best auto price"
                      className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] placeholder:text-[#5E626E]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">Category</label>
                    <select
                      required
                      value={applyCatId}
                      onChange={(e) => setApplyCatId(e.target.value)}
                      className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                    >
                      {categories.length === 0 && <option value="">Create a category first</option>}
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[12px] text-[#A1A5B0] mb-1">Selling Price (PKR)</label>
                      <input
                        type="number"
                        step="0.01"
                        min="1"
                        required
                        value={applyPricePkr}
                        onChange={(e) => setApplyPricePkr(e.target.value)}
                        placeholder="e.g. 280"
                        className="w-full h-9 px-3 text-[13px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                      />
                    </div>
                    <div>
                      <label className="block text-[12px] text-[#A1A5B0] mb-1">Min Profit Lock (PKR)</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={applyMinMarginPkr}
                        onChange={(e) => setApplyMinMarginPkr(e.target.value)}
                        className="w-full h-9 px-3 text-[13px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                      />
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[12px] text-[#A1A5B0]">Product Image (ImageKit / URL)</label>
                      <label className="text-[11px] text-[#60A5FA] hover:text-[#93C5FD] cursor-pointer inline-flex items-center gap-1">
                        <Upload className="w-3 h-3" />
                        {uploadingApplyImg ? 'Uploading...' : 'Upload Image'}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          disabled={uploadingApplyImg}
                          onChange={(e) => uploadProductImage(e, setApplyImageUrl, setUploadingApplyImg)}
                          className="hidden"
                        />
                      </label>
                    </div>
                    <input
                      type="url"
                      value={applyImageUrl}
                      onChange={(e) => setApplyImageUrl(e.target.value)}
                      placeholder="https://ik.imagekit.io/..."
                      className="w-full h-9 px-3 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                    />
                  </div>
                  <div className="space-y-2 pt-1 border-t border-[#22242A]">
                    <label className="flex items-start gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={applyEnableNameVerify}
                        onChange={(e) => setApplyEnableNameVerify(e.target.checked)}
                        className="mt-0.5 accent-[#2563EB]"
                      />
                      <div>
                        <div className="text-[12px] font-medium text-[#F4F4F5]">Enable Player Name Verification</div>
                        <div className="text-[11px] text-[#8E929E]">
                          Checks player nickname using Ragner before processing orders.
                        </div>
                      </div>
                    </label>
                    <label className="flex items-start gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={applyAllowBulkIds}
                        onChange={(e) => setApplyAllowBulkIds(e.target.checked)}
                        className="mt-0.5 accent-[#2563EB]"
                      />
                      <div>
                        <div className="text-[12px] font-medium text-[#F4F4F5]">Allow Bulk Player IDs</div>
                        <div className="text-[11px] text-[#8E929E]">
                          Shows + Add ID and comma-separated paste list at checkout. Name check is skipped for bulk orders.
                        </div>
                      </div>
                    </label>
                  </div>
                </>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setApplyGroup(null);
                    setApplySupplierItem(null);
                  }}
                  className="h-8 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    applyingGroup ||
                    uploadingApplyImg ||
                    (applyMode === 'NEW' ? categories.length === 0 : !applyTargetPkgId)
                  }
                  className="h-8 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] disabled:opacity-50"
                >
                  {applyingGroup
                    ? 'Saving...'
                    : applyMode === 'EXISTING'
                      ? 'Assign Supplier'
                      : 'Create Product'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Single-Item Add to Store Modal */}
      {publishItem && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-[460px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-2 mb-4">
              <div>
                <h3 className="text-[14px] font-semibold text-[#F4F4F5]">Add Item to Store</h3>
                <p className="text-[12px] text-[#8E929E] mt-0.5 font-mono">
                  {providerLabel(publishItem.provider)} · Supplier Cost{' '}
                  {formatUsd(publishItem.effectiveCostUsd, publishItem.costExactUsd)}
                  {publishItem.stockCount !== null ? ` · Stock ${publishItem.stockCount}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPublishItem(null)}
                className="text-[#8E929E] hover:text-[#F4F4F5]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {categories.length === 0 && (
              <div className="mb-3 p-3 rounded-[4px] border border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[12px] text-[#FBBF24]">
                No store categories exist yet. Create a category first so this product appears on the storefront.
              </div>
            )}

            <form onSubmit={handlePublishSubmit} className="space-y-3">
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Display Name</label>
                <input
                  type="text"
                  required
                  value={pubName}
                  onChange={(e) => setPubName(e.target.value)}
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
              </div>

              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Subtitle / Short Description (Optional)</label>
                <input
                  type="text"
                  maxLength={180}
                  value={pubSubtitle}
                  onChange={(e) => setPubSubtitle(e.target.value)}
                  placeholder="e.g. Global UID · Instant delivery"
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] placeholder:text-[#5E626E]"
                />
              </div>

              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Category</label>
                <select
                  required
                  value={pubCatId}
                  onChange={(e) => setPubCatId(e.target.value)}
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                >
                  {categories.length === 0 && <option value="">Create a category first</option>}
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Selling Price (PKR)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    required
                    value={pubPricePkr}
                    onChange={(e) => setPubPricePkr(e.target.value)}
                    placeholder="e.g. 280"
                    className="w-full h-9 px-3 text-[13px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Min Profit Lock (PKR)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={pubMinMarginPkr}
                    onChange={(e) => setPubMinMarginPkr(e.target.value)}
                    className="w-full h-9 px-3 text-[13px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[12px] text-[#A1A5B0]">Product Image (ImageKit / URL)</label>
                  <label className="text-[11px] text-[#60A5FA] hover:text-[#93C5FD] cursor-pointer inline-flex items-center gap-1">
                    <Upload className="w-3 h-3" />
                    {uploadingImg ? 'Uploading...' : 'Upload Image'}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      disabled={uploadingImg}
                      onChange={(e) => uploadProductImage(e, setPubImageUrl, setUploadingImg)}
                      className="hidden"
                    />
                  </label>
                </div>
                <input
                  type="url"
                  value={pubImageUrl}
                  onChange={(e) => setPubImageUrl(e.target.value)}
                  placeholder="https://ik.imagekit.io/..."
                  className="w-full h-9 px-3 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
                {pubImageUrl.trim() ? (
                  <div className="mt-2 h-24 rounded-[4px] border border-[#22242A] bg-[#0B0C0E] overflow-hidden relative flex items-center justify-center">
                    <img
                      src={pubImageUrl.trim()}
                      alt="Product preview"
                      className="w-full h-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => setPubImageUrl('')}
                      className="absolute top-1.5 right-1.5 w-6 h-6 rounded-[4px] bg-black/70 text-[#F4F4F5] flex items-center justify-center hover:bg-black"
                      aria-label="Remove image"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="mt-1.5 text-[11px] text-[#8E929E] flex items-center gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5" />
                    Optional. Upload via ImageKit or paste a direct image URL.
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Processing Mode</label>
                  <select
                    value={pubRouting}
                    onChange={(e) => setPubRouting(e.target.value as RoutingMode)}
                    className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  >
                    <option value="AUTO_BEST_PRICE">Automatic (Best Price)</option>
                    <option value="AUTO_PROVIDER">Automatic (Fixed Supplier)</option>
                    <option value="FALLBACK_CHAIN">Automatic (Fallback Chain)</option>
                    <option value="MANUAL_DASHBOARD">Manual Processing</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Preferred Supplier</label>
                  <select
                    value={pubPreferredProvider}
                    onChange={(e) => setPubPreferredProvider(e.target.value as ProviderCode)}
                    className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  >
                    <option value="RAGNER">Ragner</option>
                    <option value="TH_GAMER">TH Gamers</option>
                    <option value="GORIB">GORIB</option>
                  </select>
                </div>
              </div>

              {pubRouting === 'AUTO_BEST_PRICE' && (
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Price Group for Best Price (Optional)</label>
                  <select
                    value={pubPriceGroupId}
                    onChange={(e) => setPubPriceGroupId(e.target.value)}
                    className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  >
                    <option value="">This item only</option>
                    {priceGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name} ({g.items.length} supplier{g.items.length === 1 ? '' : 's'})
                      </option>
                    ))}
                  </select>
                  {priceGroups.length === 0 && (
                    <p className="text-[11px] text-[#8E929E] mt-1">
                      Select multiple items in All Items and click Create Price Group to compare suppliers here.
                    </p>
                  )}
                </div>
              )}

              <div className="space-y-2 pt-1 border-t border-[#22242A]">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={pubEnableNameVerify}
                    onChange={(e) => setPubEnableNameVerify(e.target.checked)}
                    className="mt-0.5 accent-[#2563EB]"
                  />
                  <div>
                    <div className="text-[12px] font-medium text-[#F4F4F5]">Enable Player Name Verification</div>
                    <div className="text-[11px] text-[#8E929E]">
                      Checks player nickname using Ragner before processing orders.
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={pubAllowBulkIds}
                    onChange={(e) => setPubAllowBulkIds(e.target.checked)}
                    className="mt-0.5 accent-[#2563EB]"
                  />
                  <div>
                    <div className="text-[12px] font-medium text-[#F4F4F5]">Allow Bulk Player IDs</div>
                    <div className="text-[11px] text-[#8E929E]">
                      Shows + Add ID and comma-separated paste list at checkout. Name check is skipped for bulk orders.
                    </div>
                  </div>
                </label>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPublishItem(null)}
                  className="h-8 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={publishing || uploadingImg || categories.length === 0}
                  className="h-8 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] disabled:opacity-50"
                >
                  {publishing ? 'Adding...' : 'Add to Store'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
