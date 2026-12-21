import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { ImageIcon, Plus, RefreshCw, Search, Trash2, Upload, X } from 'lucide-react';
import { apiFetch, ApiError } from '../../lib/api';
import type {
  AdminCategory,
  AdminPackage,
  PriceGroupRecord,
  ProviderCode,
  RoutingMode,
} from '../../types/portal';
import { StatusTag } from '../StatusTag';

interface AdminPackagesProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

interface PackageDraft {
  categoryId: string;
  subtitle: string;
  pricePkr: string;
  imageUrl: string;
  minMarginPkr: string;
  isAvailable: boolean;
  allowBulkIds: boolean;
  enableNameVerification: boolean;
  requiresPlayerId: boolean;
  routingMode: RoutingMode;
  priceGroupId: string;
  preferredProvider: string;
  providerRef: string;
}

const ROUTING_OPTIONS: Array<{ value: RoutingMode; label: string }> = [
  { value: 'AUTO_BEST_PRICE', label: 'Auto (Best Price)' },
  { value: 'AUTO_PROVIDER', label: 'Auto (Fixed)' },
  { value: 'FALLBACK_CHAIN', label: 'Auto (Fallback)' },
  { value: 'MANUAL_DASHBOARD', label: 'Manual' },
];

export function AdminPackages({ onNotify }: AdminPackagesProps) {
  const [packages, setPackages] = useState<AdminPackage[]>([]);
  const [categories, setCategories] = useState<AdminCategory[]>([]);
  const [priceGroups, setPriceGroups] = useState<PriceGroupRecord[]>([]);
  const [drafts, setDrafts] = useState<Record<string, PackageDraft>>({});
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [uploadingId, setUploadingId] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [stockFilter, setStockFilter] = useState<'ALL' | 'IN_STOCK' | 'OUT'>('ALL');
  const [modeFilter, setModeFilter] = useState<'ALL' | 'AUTO' | 'MANUAL'>('ALL');

  const [showAdd, setShowAdd] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSubtitle, setNewSubtitle] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [newCategoryId, setNewCategoryId] = useState('');
  const [newPricePkr, setNewPricePkr] = useState('');
  const [newImageUrl, setNewImageUrl] = useState('');
  const [newMinMarginPkr, setNewMinMarginPkr] = useState('0');
  const [newRouting, setNewRouting] = useState<RoutingMode>('MANUAL_DASHBOARD');
  const [newPriceGroupId, setNewPriceGroupId] = useState('');
  const [newPreferredProvider, setNewPreferredProvider] = useState<string>('');
  const [newProviderRef, setNewProviderRef] = useState('');
  const [newAllowBulkIds, setNewAllowBulkIds] = useState(false);
  const [newEnableNameVerify, setNewEnableNameVerify] = useState(true);
  const [newRequiresPlayerId, setNewRequiresPlayerId] = useState(true);
  const [uploadingNew, setUploadingNew] = useState(false);
  const [creating, setCreating] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [pkgRes, catRes, grpRes] = await Promise.all([
        apiFetch<{ packages: AdminPackage[] }>('/api/v1/admin/packages'),
        apiFetch<{ categories: AdminCategory[] }>('/api/v1/admin/categories'),
        apiFetch<{ groups: PriceGroupRecord[] }>('/api/v1/admin/price-groups'),
      ]);
      setPackages(pkgRes.packages);
      setCategories(catRes.categories);
      setPriceGroups(grpRes.groups || []);
      setNewCategoryId((prev) => prev || catRes.categories[0]?.id || '');

      const groupByPkgId = new Map<string, string>();
      for (const g of grpRes.groups || []) {
        if (g.linkedPackageId) groupByPkgId.set(g.linkedPackageId, g.id);
      }

      const nextDrafts: Record<string, PackageDraft> = {};
      for (const p of pkgRes.packages) {
        const resolvedGroupId = p.priceGroupId || groupByPkgId.get(p.id) || '';
        nextDrafts[p.id] = {
          categoryId: p.categoryId || catRes.categories[0]?.id || '',
          subtitle: p.subtitle || '',
          pricePkr: (p.price / 100).toFixed(p.price % 100 === 0 ? 0 : 2),
          imageUrl: p.imageUrl || '',
          minMarginPkr: ((p.minMarginCents || 0) / 100).toFixed((p.minMarginCents || 0) % 100 === 0 ? 0 : 2),
          isAvailable: p.isAvailable,
          allowBulkIds: Boolean(p.allowBulkIds),
          enableNameVerification: p.enableNameVerification !== false,
          requiresPlayerId: p.requiresPlayerId !== false,
          routingMode: p.routingMode,
          priceGroupId: resolvedGroupId,
          preferredProvider: p.preferredProvider || '',
          providerRef: p.providerRef || '',
        };
      }
      setDrafts(nextDrafts);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to load products.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  function updateDraft(id: string, patch: Partial<PackageDraft>) {
    setDrafts((prev) => ({
      ...prev,
      [id]: { ...prev[id], ...patch },
    }));
  }

  function uploadFileToImageKit(file: File, onSuccess: (url: string) => void, setBusy: (busy: boolean) => void) {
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
        onSuccess(res.url);
        onNotify('success', 'Image uploaded to ImageKit.');
      } catch (err) {
        onNotify('error', err instanceof ApiError ? err.message : 'Image upload failed.');
      } finally {
        setBusy(false);
      }
    };
    reader.readAsDataURL(file);
  }

  function handleRowImageUpload(pkgId: string, e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    uploadFileToImageKit(
      file,
      (url) => updateDraft(pkgId, { imageUrl: url }),
      (busy) => setUploadingId(busy ? pkgId : null)
    );
  }

  function handleNewImageUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    uploadFileToImageKit(file, (url) => setNewImageUrl(url), setUploadingNew);
  }

  async function saveRow(pkg: AdminPackage) {
    const d = drafts[pkg.id];
    if (!d) return;
    const priceNum = Number(d.pricePkr);
    const marginNum = Number(d.minMarginPkr || '0');
    if (!Number.isFinite(priceNum) || priceNum <= 0) {
      onNotify('error', 'Enter a valid selling price in PKR.');
      return;
    }

    setSavingId(pkg.id);
    try {
      const targetGroupId = d.routingMode === 'AUTO_BEST_PRICE' ? (d.priceGroupId || null) : null;
      const patchRes = await apiFetch<{ package?: { priceGroupId?: string | null } }>(
        `/api/v1/admin/packages/${pkg.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            categoryId: d.categoryId || undefined,
            subtitle: d.subtitle.trim(),
            price: Math.round(priceNum * 100),
            imageUrl: d.imageUrl.trim(),
            minMarginCents: Math.max(0, Math.round(marginNum * 100)),
            isAvailable: d.isAvailable,
            allowBulkIds: d.requiresPlayerId ? d.allowBulkIds : false,
            enableNameVerification: d.requiresPlayerId ? d.enableNameVerification : false,
            requiresPlayerId: d.requiresPlayerId,
            routingMode: d.routingMode,
            priceGroupId: targetGroupId,
            preferredProvider: (d.preferredProvider || null) as ProviderCode | null,
            providerRef: d.providerRef.trim(),
          }),
        }
      );

      // Fallback for older running servers that strip priceGroupId on PATCH
      if (targetGroupId && patchRes.package?.priceGroupId !== targetGroupId) {
        await apiFetch(`/api/v1/admin/price-groups/${targetGroupId}/apply-best-price`, {
          method: 'POST',
          body: JSON.stringify({ mode: 'EXISTING', packageId: pkg.id }),
        });
      }

      const selectedGroupName = targetGroupId
        ? priceGroups.find((g) => g.id === targetGroupId)?.name
        : null;
      onNotify(
        'success',
        selectedGroupName
          ? `Saved "${pkg.name}" with price group "${selectedGroupName}".`
          : `Saved "${pkg.name}".`
      );
      await loadData();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to save product.');
    } finally {
      setSavingId(null);
    }
  }

  async function handleDelete(pkg: AdminPackage) {
    setDeletingId(pkg.id);
    try {
      const res = await apiFetch<{ ok: boolean; archivedOrders?: number }>(
        `/api/v1/admin/packages/${pkg.id}`,
        { method: 'DELETE' }
      );
      const archived = res?.archivedOrders || 0;
      onNotify(
        'success',
        archived > 0
          ? `Deleted "${pkg.name}". Preserved ${archived} past order(s) in order history.`
          : `Deleted "${pkg.name}".`
      );
      await loadData();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Cannot delete product.');
    } finally {
      setDeletingId(null);
    }
  }

  async function handleCreatePackage(e: FormEvent) {
    e.preventDefault();
    const priceNum = Number(newPricePkr);
    const marginNum = Number(newMinMarginPkr || '0');
    if (!Number.isFinite(priceNum) || priceNum <= 0) {
      onNotify('error', 'Enter a valid selling price in PKR.');
      return;
    }
    if (!newCategoryId) {
      onNotify('error', 'Create a category in Categories first.');
      return;
    }

    setCreating(true);
    try {
      const targetGroupId = newRouting === 'AUTO_BEST_PRICE' ? (newPriceGroupId || null) : null;
      const createRes = await apiFetch<{ package?: { id?: string; priceGroupId?: string | null } }>(
        '/api/v1/admin/packages',
        {
          method: 'POST',
          body: JSON.stringify({
            name: newName.trim(),
            subtitle: newSubtitle.trim(),
            slug: newSlug.trim().toLowerCase(),
            categoryId: newCategoryId,
            price: Math.round(priceNum * 100),
            imageUrl: newImageUrl.trim(),
            minMarginCents: Math.max(0, Math.round(marginNum * 100)),
            isAvailable: true,
            allowBulkIds: newRequiresPlayerId ? newAllowBulkIds : false,
            enableNameVerification: newRequiresPlayerId ? newEnableNameVerify : false,
            requiresPlayerId: newRequiresPlayerId,
            routingMode: newRouting,
            priceGroupId: targetGroupId,
            preferredProvider: (newPreferredProvider || null) as ProviderCode | null,
            providerRef: newProviderRef.trim() || undefined,
          }),
        }
      );
      if (
        targetGroupId &&
        createRes.package?.id &&
        createRes.package?.priceGroupId !== targetGroupId
      ) {
        await apiFetch(`/api/v1/admin/price-groups/${targetGroupId}/apply-best-price`, {
          method: 'POST',
          body: JSON.stringify({ mode: 'EXISTING', packageId: createRes.package.id }),
        });
      }
      setShowAdd(false);
      setNewName('');
      setNewSubtitle('');
      setNewSlug('');
      setNewPricePkr('');
      setNewImageUrl('');
      setNewProviderRef('');
      setNewPriceGroupId('');
      setNewAllowBulkIds(false);
      setNewEnableNameVerify(true);
      setNewRequiresPlayerId(true);
      setNewRouting('MANUAL_DASHBOARD');
      onNotify('success', 'Product added to store.');
      await loadData();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to add product.');
    } finally {
      setCreating(false);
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
    <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
      <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-[#F4F4F5]">
            Added Products & Prices (PKR)
          </h2>
          <p className="text-[12px] text-[#8E929E] mt-0.5 font-mono tabular-nums">
            Total: {packages.length} · In stock: {inStockCount} · Manual: {manualCount}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => loadData()}
            className="h-8 px-2.5 text-[12px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[4px] flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="h-8 px-3 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Manual Product
          </button>
        </div>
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

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[#22242A] text-[11px] font-medium text-[#8E929E]">
              <th className="py-2.5 px-4">Product</th>
              <th className="py-2.5 px-3">Category</th>
              <th className="py-2.5 px-3">Image</th>
              <th className="py-2.5 px-3">Processing</th>
              <th className="py-2.5 px-3">Price (PKR)</th>
              <th className="py-2.5 px-3">Stock</th>
              <th className="py-2.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#22242A] text-[13px]">
            {loading ? (
              <tr>
                <td colSpan={7} className="py-10 text-center text-[#8E929E]">
                  Loading products...
                </td>
              </tr>
            ) : filteredPackages.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-10 text-center text-[#8E929E]">
                  {packages.length === 0
                    ? 'No products in your store yet. Add items from All Items or create a manual product above.'
                    : 'No products match your search or filters.'}
                </td>
              </tr>
            ) : (
              filteredPackages.map((pkg) => {
                const d = drafts[pkg.id];
                if (!d) return null;
                const linkedGroupId =
                  pkg.priceGroupId ||
                  priceGroups.find((g) => g.linkedPackageId === pkg.id)?.id ||
                  '';
                const isDirty =
                  d.categoryId !== (pkg.categoryId || '') ||
                  d.subtitle.trim() !== (pkg.subtitle || '') ||
                  Math.round(Number(d.pricePkr) * 100) !== pkg.price ||
                  d.imageUrl.trim() !== (pkg.imageUrl || '') ||
                  Math.round(Number(d.minMarginPkr || '0') * 100) !== (pkg.minMarginCents || 0) ||
                  d.isAvailable !== pkg.isAvailable ||
                  d.allowBulkIds !== Boolean(pkg.allowBulkIds) ||
                  d.enableNameVerification !== (pkg.enableNameVerification !== false) ||
                  d.requiresPlayerId !== (pkg.requiresPlayerId !== false) ||
                  d.routingMode !== pkg.routingMode ||
                  d.priceGroupId !== linkedGroupId ||
                  d.preferredProvider !== (pkg.preferredProvider || '') ||
                  d.providerRef !== (pkg.providerRef || '');

                return (
                  <tr key={pkg.id} className="hover:bg-[#1A1C21]">
                    <td className="py-2.5 px-4">
                      <div className="flex items-start gap-2.5">
                        {d.imageUrl.trim() ? (
                          <img
                            src={d.imageUrl.trim()}
                            alt={pkg.name}
                            className="w-10 h-7 mt-0.5 object-cover rounded-[3px] border border-[#22242A] bg-[#0B0C0E] shrink-0"
                          />
                        ) : (
                          <div className="w-10 h-7 mt-0.5 rounded-[3px] border border-[#22242A] bg-[#0B0C0E] flex items-center justify-center shrink-0">
                            <ImageIcon className="w-3.5 h-3.5 text-[#5E626E]" />
                          </div>
                        )}
                        <div className="min-w-0 space-y-1">
                          <div className="font-medium text-[#F4F4F5] truncate max-w-[200px]">{pkg.name}</div>
                          <input
                            type="text"
                            maxLength={180}
                            value={d.subtitle}
                            onChange={(e) => updateDraft(pkg.id, { subtitle: e.target.value })}
                            placeholder="Short subtitle..."
                            className="w-48 h-6 px-1.5 text-[11px] bg-[#0B0C0E] border border-[#22242A] rounded-[3px] text-[#D4D6DC] placeholder:text-[#5E626E]"
                          />
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#8E929E]">
                            <span className="font-mono truncate max-w-[120px]">{pkg.providerRef || 'Manual'}</span>
                            <label className="inline-flex items-center gap-1 cursor-pointer text-[#60A5FA]">
                              <input
                                type="checkbox"
                                checked={!d.requiresPlayerId}
                                onChange={(e) => {
                                  const isRedeem = e.target.checked;
                                  updateDraft(pkg.id, {
                                    requiresPlayerId: !isRedeem,
                                    ...(isRedeem ? { allowBulkIds: false, enableNameVerification: false } : {}),
                                  });
                                }}
                                className="accent-[#2563EB]"
                              />
                              Redeem Code (No UID)
                            </label>
                            <label className={`inline-flex items-center gap-1 ${d.requiresPlayerId ? 'cursor-pointer text-[#A1A5B0]' : 'opacity-40 pointer-events-none text-[#5E626E]'}`}>
                              <input
                                type="checkbox"
                                checked={d.requiresPlayerId && d.allowBulkIds}
                                disabled={!d.requiresPlayerId}
                                onChange={(e) => updateDraft(pkg.id, { allowBulkIds: e.target.checked })}
                                className="accent-[#2563EB]"
                              />
                              Bulk IDs
                            </label>
                            <label className={`inline-flex items-center gap-1 ${d.requiresPlayerId ? 'cursor-pointer text-[#A1A5B0]' : 'opacity-40 pointer-events-none text-[#5E626E]'}`}>
                              <input
                                type="checkbox"
                                checked={d.requiresPlayerId && d.enableNameVerification}
                                disabled={!d.requiresPlayerId}
                                onChange={(e) =>
                                  updateDraft(pkg.id, { enableNameVerification: e.target.checked })
                                }
                                className="accent-[#2563EB]"
                              />
                              Name Check
                            </label>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <select
                        value={d.categoryId}
                        onChange={(e) => updateDraft(pkg.id, { categoryId: e.target.value })}
                        className="h-8 px-2 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] max-w-[140px]"
                      >
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="url"
                          value={d.imageUrl}
                          onChange={(e) => updateDraft(pkg.id, { imageUrl: e.target.value })}
                          placeholder="https://..."
                          className="w-32 h-8 px-2 text-[11px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#D4D6DC] placeholder:text-[#5E626E]"
                        />
                        <label
                          title="Upload to ImageKit"
                          className="h-8 w-8 shrink-0 rounded-[4px] border border-[#22242A] bg-[#0B0C0E] hover:bg-[#1A1C21] text-[#A1A5B0] hover:text-[#F4F4F5] flex items-center justify-center cursor-pointer"
                        >
                          <Upload className={`w-3.5 h-3.5 ${uploadingId === pkg.id ? 'animate-pulse text-[#60A5FA]' : ''}`} />
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            disabled={uploadingId === pkg.id}
                            onChange={(e) => handleRowImageUpload(pkg.id, e)}
                            className="hidden"
                          />
                        </label>
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-col gap-1.5">
                        <select
                          value={d.routingMode}
                          onChange={(e) => updateDraft(pkg.id, { routingMode: e.target.value as RoutingMode })}
                          className="h-8 px-2 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                        >
                          {ROUTING_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                          {!ROUTING_OPTIONS.some((o) => o.value === d.routingMode) && (
                            <option value={d.routingMode}>{d.routingMode}</option>
                          )}
                        </select>
                        {d.routingMode === 'AUTO_BEST_PRICE' && (
                          <select
                            value={d.priceGroupId}
                            onChange={(e) => updateDraft(pkg.id, { priceGroupId: e.target.value })}
                            aria-label="Select price group for best price"
                            className="h-7 px-2 text-[11px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#93C5FD] max-w-[165px]"
                          >
                            <option value="">No group (current map)</option>
                            {priceGroups.map((g) => (
                              <option key={g.id} value={g.id}>
                                Group: {g.name} ({g.items.length})
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <input
                        type="number"
                        step="0.01"
                        min="1"
                        value={d.pricePkr}
                        onChange={(e) => updateDraft(pkg.id, { pricePkr: e.target.value })}
                        className="w-24 h-8 px-2 text-[12px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                      />
                    </td>
                    <td className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => updateDraft(pkg.id, { isAvailable: !d.isAvailable })}
                      >
                        <StatusTag
                          label={d.isAvailable ? 'In Stock' : 'Out'}
                          tone={d.isAvailable ? 'success' : 'danger'}
                        />
                      </button>
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={savingId === pkg.id || !isDirty}
                          onClick={() => saveRow(pkg)}
                          className="h-7 px-2.5 text-[11px] font-medium rounded-[4px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#22242A] disabled:text-[#5E626E] text-white transition-colors"
                        >
                          {savingId === pkg.id ? 'Saving...' : 'Save'}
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

      {showAdd && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-[460px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-[14px] font-semibold text-[#F4F4F5]">Add Manual Product</h3>
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="text-[#8E929E] hover:text-[#F4F4F5]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreatePackage} className="space-y-3">
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Product Name</label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNewName(val);
                    if (!newSlug) {
                      setNewSlug(
                        val
                          .toLowerCase()
                          .replace(/[^a-z0-9]+/g, '-')
                          .replace(/(^-|-$)/g, '')
                      );
                    }
                  }}
                  placeholder="e.g. Huawei Login 660 UC"
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Subtitle / Short Description (Optional)</label>
                <input
                  type="text"
                  maxLength={180}
                  value={newSubtitle}
                  onChange={(e) => setNewSubtitle(e.target.value)}
                  placeholder="e.g. Global UID · Instant delivery"
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] placeholder:text-[#5E626E]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Slug</label>
                  <input
                    type="text"
                    required
                    pattern="[a-z0-9-]+"
                    value={newSlug}
                    onChange={(e) => setNewSlug(e.target.value)}
                    placeholder="huawei-660-uc"
                    className="w-full h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Category</label>
                  <select
                    required
                    value={newCategoryId}
                    onChange={(e) => setNewCategoryId(e.target.value)}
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
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Selling Price (PKR)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    required
                    value={newPricePkr}
                    onChange={(e) => setNewPricePkr(e.target.value)}
                    placeholder="e.g. 2650"
                    className="w-full h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Processing Mode</label>
                  <select
                    value={newRouting}
                    onChange={(e) => setNewRouting(e.target.value as RoutingMode)}
                    className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  >
                    {ROUTING_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {newRouting === 'AUTO_BEST_PRICE' && (
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Price Group for Best Price</label>
                  <select
                    value={newPriceGroupId}
                    onChange={(e) => setNewPriceGroupId(e.target.value)}
                    className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  >
                    <option value="">None (use manual supplier ref)</option>
                    {priceGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name} ({g.items.length} supplier{g.items.length === 1 ? '' : 's'})
                      </option>
                    ))}
                  </select>
                  {priceGroups.length === 0 && (
                    <p className="text-[11px] text-[#8E929E] mt-1">
                      Create a group from <span className="text-[#F4F4F5]">All Items</span> by checking items and clicking Create Price Group.
                    </p>
                  )}
                </div>
              )}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[12px] text-[#A1A5B0]">Product Image (ImageKit / URL)</label>
                  <label className="text-[11px] text-[#60A5FA] hover:text-[#93C5FD] cursor-pointer inline-flex items-center gap-1">
                    <Upload className="w-3 h-3" />
                    {uploadingNew ? 'Uploading...' : 'Upload Image'}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      disabled={uploadingNew}
                      onChange={handleNewImageUpload}
                      className="hidden"
                    />
                  </label>
                </div>
                <input
                  type="url"
                  value={newImageUrl}
                  onChange={(e) => setNewImageUrl(e.target.value)}
                  placeholder="https://ik.imagekit.io/..."
                  className="w-full h-9 px-3 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
                {newImageUrl.trim() && (
                  <div className="mt-2 h-20 rounded-[4px] border border-[#22242A] bg-[#0B0C0E] overflow-hidden relative">
                    <img src={newImageUrl.trim()} alt="Preview" className="w-full h-full object-cover" />
                    <button
                      type="button"
                      onClick={() => setNewImageUrl('')}
                      className="absolute top-1 right-1 w-5 h-5 rounded-[3px] bg-black/75 text-white flex items-center justify-center"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Supplier Code (Optional)</label>
                  <input
                    type="text"
                    value={newProviderRef}
                    onChange={(e) => setNewProviderRef(e.target.value)}
                    placeholder="Leave blank for manual"
                    className="w-full h-9 px-3 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Preferred Supplier</label>
                  <select
                    value={newPreferredProvider}
                    onChange={(e) => setNewPreferredProvider(e.target.value)}
                    className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  >
                    <option value="">None / Auto</option>
                    <option value="RAGNER">Ragner</option>
                    <option value="TH_GAMER">TH Gamers</option>
                    <option value="GORIB">GORIB</option>
                  </select>
                </div>
              </div>
              <div className="space-y-2 pt-1 border-t border-[#22242A]">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={!newRequiresPlayerId}
                    onChange={(e) => {
                      const isRedeem = e.target.checked;
                      setNewRequiresPlayerId(!isRedeem);
                      if (isRedeem) {
                        setNewAllowBulkIds(false);
                        setNewEnableNameVerify(false);
                      }
                    }}
                    className="mt-0.5 accent-[#2563EB]"
                  />
                  <div>
                    <div className="text-[12px] font-medium text-[#60A5FA]">Redeem Code / Voucher (No UID required)</div>
                    <div className="text-[11px] text-[#8E929E]">
                      Customers don&apos;t enter a Player ID. Returns redeem code(s) directly in their Orders tab (from supplier or entered by you on Complete).
                    </div>
                  </div>
                </label>
                <label className={`flex items-start gap-2.5 select-none ${newRequiresPlayerId ? 'cursor-pointer' : 'opacity-40 pointer-events-none'}`}>
                  <input
                    type="checkbox"
                    checked={newRequiresPlayerId && newEnableNameVerify}
                    disabled={!newRequiresPlayerId}
                    onChange={(e) => setNewEnableNameVerify(e.target.checked)}
                    className="mt-0.5 accent-[#2563EB]"
                  />
                  <div>
                    <div className="text-[12px] font-medium text-[#F4F4F5]">Enable Player Name Verification</div>
                    <div className="text-[11px] text-[#8E929E]">
                      Checks player nickname using Ragner before processing orders.
                    </div>
                  </div>
                </label>
                <label className={`flex items-start gap-2.5 select-none ${newRequiresPlayerId ? 'cursor-pointer' : 'opacity-40 pointer-events-none'}`}>
                  <input
                    type="checkbox"
                    checked={newRequiresPlayerId && newAllowBulkIds}
                    disabled={!newRequiresPlayerId}
                    onChange={(e) => setNewAllowBulkIds(e.target.checked)}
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
                  onClick={() => setShowAdd(false)}
                  className="h-8 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating || uploadingNew || categories.length === 0}
                  className="h-8 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] disabled:opacity-50"
                >
                  {creating ? 'Adding...' : 'Add Product'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
