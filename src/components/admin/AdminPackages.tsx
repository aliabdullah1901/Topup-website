import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import {
  Calculator,
  CheckCircle2,
  ImageIcon,
  Layers,
  Pencil,
  Plus,
  ReceiptText,
  RefreshCw,
  Search,
  ShieldCheck,
  ShoppingCart,
  Ticket,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { PlaceDirectOrderModal } from './PlaceDirectOrderModal';
import { apiFetch, ApiError, formatPkr } from '../../lib/api';
import { computeLivePricingPreview } from '../../lib/pricing';
import type {
  AdminCategory,
  AdminPackage,
  PriceGroupRecord,
  PricingSettings,
  ProfitMarginMode,
  ProviderCode,
  RoutingMode,
} from '../../types/portal';
import {
  PRODUCT_RECEIPT_TYPE_OPTIONS,
  type ProductReceiptType,
} from '../../types/receipt';
import { StatusTag } from '../StatusTag';

interface AdminPackagesProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

interface ProductFormState {
  name: string;
  subtitle: string;
  slug: string;
  categoryId: string;
  notes: string;
  pricePkr: string;
  minMarginPkr: string;
  apiCostUsd: string;
  profitMarginMode: ProfitMarginMode;
  profitMarginValue: string;
  roundingStep: 1 | 5 | 10;
  imageUrl: string;
  isAvailable: boolean;
  requiresPlayerId: boolean;
  allowBulkIds: boolean;
  enableNameVerification: boolean;
  routingMode: RoutingMode;
  priceGroupId: string;
  preferredProvider: string;
  providerRef: string;
  receiptType: ProductReceiptType;
  receiptUcAmount: string;
  receiptGameTitle: string;
  receiptProductName: string;
  receiptVipPoints: string;
}

const ROUTING_OPTIONS: Array<{ value: RoutingMode; label: string }> = [
  { value: 'AUTO_BEST_PRICE', label: 'Auto (Best Price)' },
  { value: 'AUTO_PROVIDER', label: 'Auto (Fixed)' },
  { value: 'FALLBACK_CHAIN', label: 'Auto (Fallback)' },
  { value: 'MANUAL_DASHBOARD', label: 'Manual' },
];

const MARGIN_MODE_OPTIONS: Array<{ value: ProfitMarginMode; label: string }> = [
  { value: 'GLOBAL_RANGE', label: 'Global Range (PKR)' },
  { value: 'FIXED_PKR', label: 'Fixed Profit (PKR)' },
  { value: 'PERCENT', label: 'Markup (%)' },
];

const ROUNDING_STEPS: Array<1 | 5 | 10> = [1, 5, 10];

function getRoutingLabel(mode: RoutingMode): string {
  return ROUTING_OPTIONS.find((o) => o.value === mode)?.label || mode;
}

function emptyForm(defaultCategoryId = ''): ProductFormState {
  return {
    name: '',
    subtitle: '',
    slug: '',
    categoryId: defaultCategoryId,
    notes: '',
    pricePkr: '',
    minMarginPkr: '0',
    apiCostUsd: '',
    profitMarginMode: 'GLOBAL_RANGE',
    profitMarginValue: '',
    roundingStep: 1,
    imageUrl: '',
    isAvailable: true,
    requiresPlayerId: true,
    allowBulkIds: false,
    enableNameVerification: true,
    routingMode: 'MANUAL_DASHBOARD',
    priceGroupId: '',
    preferredProvider: '',
    providerRef: '',
    receiptType: 'NONE',
    receiptUcAmount: '',
    receiptGameTitle: 'PUBG MOBILE',
    receiptProductName: '',
    receiptVipPoints: '',
  };
}

interface ToggleSwitchCardProps {
  icon: ReactNode;
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  accent?: 'blue' | 'emerald' | 'amber';
  onChange: (next: boolean) => void;
}

function ToggleSwitchCard({
  icon,
  title,
  description,
  checked,
  disabled = false,
  accent = 'blue',
  onChange,
}: ToggleSwitchCardProps) {
  const activeBorder =
    accent === 'emerald'
      ? 'border-[#10B981]/50 bg-[#10B981]/8'
      : accent === 'amber'
        ? 'border-[#F59E0B]/50 bg-[#F59E0B]/8'
        : 'border-[#2563EB]/55 bg-[#2563EB]/10';
  const activeTrack =
    accent === 'emerald'
      ? 'bg-[#10B981]'
      : accent === 'amber'
        ? 'bg-[#F59E0B]'
        : 'bg-[#2563EB]';
  const activeIcon =
    accent === 'emerald'
      ? 'text-[#34D399]'
      : accent === 'amber'
        ? 'text-[#FBBF24]'
        : 'text-[#60A5FA]';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`w-full text-left flex items-center justify-between gap-3 px-3.5 py-3 rounded-[8px] border transition-colors ${
        disabled
          ? 'opacity-45 cursor-not-allowed border-[#22242A] bg-[#0B0C0E]/60'
          : checked
            ? activeBorder
            : 'border-[#22242A] bg-[#0B0C0E] hover:border-[#343844]'
      }`}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <div
          className={`mt-0.5 w-7 h-7 rounded-[6px] border border-white/5 bg-[#131417] flex items-center justify-center shrink-0 ${
            checked && !disabled ? activeIcon : 'text-[#71717A]'
          }`}
        >
          {icon}
        </div>
        <div className="min-w-0">
          <div className="text-[12.5px] font-medium text-[#F4F4F5] leading-snug">{title}</div>
          <div className="text-[11px] text-[#8E929E] leading-snug mt-0.5">{description}</div>
        </div>
      </div>

      <span
        aria-hidden="true"
        className={`relative inline-flex h-6 w-11 shrink-0 rounded-full p-0.5 transition-colors ${
          checked && !disabled ? activeTrack : 'bg-[#272A32]'
        }`}
      >
        <span
          className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </span>
    </button>
  );
}

interface ReceiptTypeSelectorProps {
  value: ProductReceiptType;
  disabled?: boolean;
  onChange: (next: ProductReceiptType) => void;
}

function ReceiptTypeSelector({ value, disabled = false, onChange }: ReceiptTypeSelectorProps) {
  return (
    <div className={`grid grid-cols-1 sm:grid-cols-2 gap-2 ${disabled ? 'opacity-45 pointer-events-none' : ''}`}>
      {PRODUCT_RECEIPT_TYPE_OPTIONS.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            disabled={disabled}
            onClick={() => onChange(opt.value)}
            className={`text-left p-2.5 rounded-[7px] border transition-colors ${
              active
                ? 'border-[#2563EB]/70 bg-[#2563EB]/12'
                : 'border-[#22242A] bg-[#0B0C0E] hover:border-[#343844]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className={`text-[12px] font-semibold ${active ? 'text-[#93C5FD]' : 'text-[#F4F4F5]'}`}>
                {opt.label}
              </span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#181A20] text-[#9CA3AF] border border-[#262932]">
                {opt.prefix}
              </span>
            </div>
            <p className="text-[10.5px] text-[#8E929E] mt-1 leading-snug">{opt.description}</p>
          </button>
        );
      })}
    </div>
  );
}

export function AdminPackages({ onNotify }: AdminPackagesProps) {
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
  const [form, setForm] = useState<ProductFormState>(() => emptyForm());
  const [previewRate, setPreviewRate] = useState<string>('292');
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [directOrderModal, setDirectOrderModal] = useState<{
    open: boolean;
    pkg: AdminPackage | null;
  }>({ open: false, pkg: null });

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
      await apiFetch(`/api/v1/admin/packages/${pkg.id}`, {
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
    setForm(emptyForm(categories[0]?.id || ''));
    setPreviewRate(pricingRate || '292');
    setSlugManuallyEdited(false);
    setModalError(null);
    setModalMode('add');
  }

  function openEditModal(pkg: AdminPackage) {
    const linkedGroupId =
      pkg.priceGroupId ||
      priceGroups.find((g) => g.linkedPackageId === pkg.id)?.id ||
      '';
    setEditingPkg(pkg);
    setPreviewRate(pricingRate || '292');
    setSlugManuallyEdited(true);
    setModalError(null);
    setForm({
      name: pkg.name,
      subtitle: pkg.subtitle || '',
      slug: pkg.slug,
      categoryId: pkg.categoryId || categories[0]?.id || '',
      notes: pkg.notes || '',
      pricePkr: (pkg.price / 100).toFixed(pkg.price % 100 === 0 ? 0 : 2),
      minMarginPkr: ((pkg.minMarginCents || 0) / 100).toFixed(
        (pkg.minMarginCents || 0) % 100 === 0 ? 0 : 2
      ),
      apiCostUsd:
        typeof pkg.manualApiCostUsd === 'number' && pkg.manualApiCostUsd > 0
          ? String(pkg.manualApiCostUsd)
          : '',
      profitMarginMode: pkg.profitMarginMode || 'GLOBAL_RANGE',
      profitMarginValue:
        typeof pkg.profitMarginValue === 'number' && Number.isFinite(pkg.profitMarginValue)
          ? String(pkg.profitMarginValue)
          : '',
      roundingStep:
        pkg.roundingStep === 5 || pkg.roundingStep === 10 ? pkg.roundingStep : 1,
      imageUrl: pkg.imageUrl || '',
      isAvailable: pkg.isAvailable,
      requiresPlayerId: pkg.requiresPlayerId !== false,
      allowBulkIds: Boolean(pkg.allowBulkIds),
      enableNameVerification: pkg.enableNameVerification !== false,
      routingMode: pkg.routingMode,
      priceGroupId: linkedGroupId,
      preferredProvider: pkg.preferredProvider || '',
      providerRef: pkg.providerRef || '',
      receiptType: (pkg.receiptType as ProductReceiptType) || 'NONE',
      receiptUcAmount:
        typeof pkg.receiptUcAmount === 'number' && pkg.receiptUcAmount > 0
          ? String(pkg.receiptUcAmount)
          : '',
      receiptGameTitle: pkg.receiptGameTitle || 'PUBG MOBILE',
      receiptProductName: pkg.receiptProductName || '',
      receiptVipPoints:
        typeof pkg.receiptVipPoints === 'number' && pkg.receiptVipPoints > 0
          ? String(pkg.receiptVipPoints)
          : '',
    });
    setModalMode('edit');
  }

  function closeModal() {
    if (submitting) return;
    setModalMode('closed');
    setEditingPkg(null);
    setModalError(null);
  }

  function patchForm(patch: Partial<ProductFormState>) {
    setModalError(null);
    setForm((prev) => ({ ...prev, ...patch }));
  }

  function handleImageUpload(e: ChangeEvent<HTMLInputElement>) {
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
      setUploadingImage(true);
      try {
        const res = await apiFetch<{ url: string }>('/api/v1/admin/upload-image', {
          method: 'POST',
          body: JSON.stringify({
            dataUrl: reader.result,
            fileName: file.name.replace(/\.[^.]+$/, ''),
            folder: '/topupstore/products',
          }),
        });
        patchForm({ imageUrl: res.url });
        onNotify('success', 'Image uploaded to ImageKit.');
      } catch (err) {
        onNotify('error', err instanceof ApiError ? err.message : 'Image upload failed.');
      } finally {
        setUploadingImage(false);
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setModalError(null);
    const priceNum = Number(form.pricePkr);
    const marginNum = Number(form.minMarginPkr || '0');
    if (!Number.isFinite(priceNum) || priceNum <= 0) {
      setModalError('Enter a valid selling price in PKR.');
      return;
    }
    if (!Number.isFinite(marginNum) || marginNum < 0) {
      setModalError('Minimum safety margin must be 0 or greater.');
      return;
    }
    if (!form.categoryId) {
      setModalError('Create a category in Categories first.');
      return;
    }

    const parsedApiCostUsd = form.apiCostUsd.trim() ? Number(form.apiCostUsd) : null;
    if (
      parsedApiCostUsd !== null &&
      (!Number.isFinite(parsedApiCostUsd) || parsedApiCostUsd < 0 || parsedApiCostUsd > 100_000)
    ) {
      setModalError('API Cost (USD) must be a valid non-negative number.');
      return;
    }

    const parsedProfitMarginValue =
      form.profitMarginMode === 'GLOBAL_RANGE'
        ? null
        : form.profitMarginValue.trim()
          ? Number(form.profitMarginValue)
          : null;
    if (
      form.profitMarginMode !== 'GLOBAL_RANGE' &&
      parsedProfitMarginValue !== null &&
      (!Number.isFinite(parsedProfitMarginValue) || parsedProfitMarginValue < 0 || parsedProfitMarginValue > 1_000_000)
    ) {
      setModalError('Enter a valid non-negative profit margin value.');
      return;
    }

    const parsedUc = form.receiptUcAmount.trim() ? Math.floor(Number(form.receiptUcAmount)) : null;
    if (parsedUc !== null && (!Number.isFinite(parsedUc) || parsedUc <= 0)) {
      setModalError('Receipt UC amount must be a positive number.');
      return;
    }

    const parsedVipPoints = form.receiptVipPoints.trim()
      ? Math.floor(Number(form.receiptVipPoints))
      : null;
    if (parsedVipPoints !== null && (!Number.isFinite(parsedVipPoints) || parsedVipPoints < 0)) {
      setModalError('VIP Points must be 0 or a positive number.');
      return;
    }

    const normalizedSlug = (form.slug || form.name)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-+|-+$)/g, '');
    if (modalMode === 'add' && !normalizedSlug) {
      setModalError('Enter a valid product slug (letters, numbers, and hyphens).');
      return;
    }

    const effectiveReceiptType: ProductReceiptType = form.requiresPlayerId
      ? form.receiptType
      : 'NONE';
    const targetGroupId =
      form.routingMode === 'AUTO_BEST_PRICE' ? (form.priceGroupId || null) : null;

    const sharedPayload = {
      name: form.name.trim(),
      subtitle: form.subtitle.trim(),
      notes: form.notes.trim(),
      categoryId: form.categoryId,
      price: Math.round(priceNum * 100),
      imageUrl: form.imageUrl.trim(),
      minMarginCents: Math.max(0, Math.round(marginNum * 100)),
      apiCostUsd: parsedApiCostUsd !== null ? Number(parsedApiCostUsd.toFixed(4)) : null,
      profitMarginMode: form.profitMarginMode,
      profitMarginValue:
        parsedProfitMarginValue !== null ? Number(parsedProfitMarginValue.toFixed(2)) : null,
      roundingStep: form.roundingStep,
      isAvailable: form.isAvailable,
      allowBulkIds: form.requiresPlayerId ? form.allowBulkIds : false,
      enableNameVerification: form.requiresPlayerId ? form.enableNameVerification : false,
      requiresPlayerId: form.requiresPlayerId,
      receiptType: effectiveReceiptType,
      receiptUcAmount: effectiveReceiptType !== 'NONE' ? parsedUc : null,
      receiptGameTitle: form.receiptGameTitle.trim() || 'PUBG MOBILE',
      receiptProductName:
        effectiveReceiptType === 'ORDER_CARD_SG' ? form.receiptProductName.trim() : '',
      receiptVipPoints:
        effectiveReceiptType === 'ORDER_CARD_SG' && parsedVipPoints && parsedVipPoints > 0
          ? parsedVipPoints
          : null,
      routingMode: form.routingMode,
      priceGroupId: targetGroupId,
      preferredProvider: (form.preferredProvider || null) as ProviderCode | null,
    };

    setSubmitting(true);
    try {
      if (modalMode === 'add') {
        const createRes = await apiFetch<{ package?: { id?: string; priceGroupId?: string | null } }>(
          '/api/v1/admin/packages',
          {
            method: 'POST',
            body: JSON.stringify({
              ...sharedPayload,
              slug: normalizedSlug,
              providerRef: form.providerRef.trim() || undefined,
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
        onNotify('success', `Added "${form.name.trim()}" to store.`);
      } else if (modalMode === 'edit' && editingPkg) {
        const patchRes = await apiFetch<{ package?: { priceGroupId?: string | null } }>(
          `/api/v1/admin/packages/${editingPkg.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              ...sharedPayload,
              providerRef: form.providerRef.trim(),
            }),
          }
        );

        if (targetGroupId && patchRes.package?.priceGroupId !== targetGroupId) {
          await apiFetch(`/api/v1/admin/price-groups/${targetGroupId}/apply-best-price`, {
            method: 'POST',
            body: JSON.stringify({ mode: 'EXISTING', packageId: editingPkg.id }),
          });
        }
        onNotify('success', `Saved changes to "${form.name.trim()}".`);
      }

      setModalMode('closed');
      setEditingPkg(null);
      setModalError(null);
      await loadData();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Failed to save product.';
      setModalError(msg);
      onNotify('error', msg);
    } finally {
      setSubmitting(false);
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

  const supplierFallbackCostUsd =
    modalMode === 'edit' &&
    editingPkg?.costSupplier &&
    typeof editingPkg.apiCostUsd === 'number' &&
    editingPkg.apiCostUsd > 0
      ? editingPkg.apiCostUsd
      : null;

  const livePricing = useMemo(() => {
    const manualCostRaw = form.apiCostUsd.trim();
    const parsedManual = manualCostRaw ? Number(manualCostRaw) : null;
    const effectiveCostUsd =
      parsedManual !== null && Number.isFinite(parsedManual) && parsedManual > 0
        ? parsedManual
        : supplierFallbackCostUsd;
    const parsedPreviewRate = Number(previewRate);
    const globalRate = Number(pricingRate);
    const effectiveRate =
      Number.isFinite(parsedPreviewRate) && parsedPreviewRate > 0
        ? parsedPreviewRate
        : Number.isFinite(globalRate) && globalRate > 0
          ? globalRate
          : 292;
    const parsedMinProfit = Number(targetMinPkr);
    const parsedMaxProfit = Number(targetMaxPkr);
    const parsedMarginVal = form.profitMarginValue.trim() ? Number(form.profitMarginValue) : null;
    const parsedSalePrice = form.pricePkr.trim() ? Number(form.pricePkr) : null;

    return computeLivePricingPreview({
      apiCostUsd: effectiveCostUsd,
      usdToPkrRate: effectiveRate,
      targetProfitMinPkr: Number.isFinite(parsedMinProfit) && parsedMinProfit >= 0 ? parsedMinProfit : 20,
      targetProfitMaxPkr: Number.isFinite(parsedMaxProfit) && parsedMaxProfit >= 0 ? parsedMaxProfit : 30,
      profitMarginMode: form.profitMarginMode,
      profitMarginValue:
        parsedMarginVal !== null && Number.isFinite(parsedMarginVal) && parsedMarginVal >= 0
          ? parsedMarginVal
          : null,
      roundingStep: form.roundingStep,
      salePricePkr:
        parsedSalePrice !== null && Number.isFinite(parsedSalePrice) && parsedSalePrice > 0
          ? parsedSalePrice
          : null,
    });
  }, [
    form.apiCostUsd,
    form.profitMarginMode,
    form.profitMarginValue,
    form.roundingStep,
    form.pricePkr,
    previewRate,
    pricingRate,
    targetMinPkr,
    targetMaxPkr,
    supplierFallbackCostUsd,
  ]);

  return (
    <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
      <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-[#F4F4F5]">
            Products &amp; Prices (PKR)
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
            disabled={packages.length === 0}
            onClick={() => setDirectOrderModal({ open: true, pkg: packages[0] || null })}
            className="h-8 px-3 text-[12px] font-medium text-[#93C5FD] hover:text-white border border-[#2563EB]/50 bg-[#2563EB]/10 hover:bg-[#2563EB]/20 disabled:opacity-40 rounded-[4px] flex items-center gap-1.5"
          >
            <ShoppingCart className="w-3.5 h-3.5" />
            Direct Order
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="h-8 px-3 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] flex items-center gap-1.5"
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

      <div className="overflow-x-auto">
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
                      <StatusTag
                        label={pkg.isAvailable ? 'In Stock' : 'Out'}
                        tone={pkg.isAvailable ? 'success' : 'danger'}
                      />
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setDirectOrderModal({ open: true, pkg })}
                          title="Place direct order for this product"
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

      {/* UNIFIED ADD / EDIT PRODUCT POPUP MODAL */}
      {modalMode !== 'closed' && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-3 sm:p-4 overflow-x-hidden">
          <div className="w-full max-w-[640px] bg-[#131417] border border-[#22242A] rounded-[8px] max-h-[92dvh] flex flex-col overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-[#22242A] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold text-[#F4F4F5] truncate">
                  {modalMode === 'add' ? 'Add Product' : `Edit Product — ${editingPkg?.name || ''}`}
                </h3>
                <p className="text-[11.5px] text-[#8E929E] mt-0.5">
                  Configure product details, USD→PKR pricing, profit margins, routing, and receipt format.
                </p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                aria-label="Close product modal"
                className="w-7 h-7 rounded-[4px] text-[#8E929E] hover:text-[#F4F4F5] hover:bg-[#1E2026] flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="overflow-y-auto overflow-x-hidden flex-1 p-4 sm:p-5 space-y-5">
              {/* Basic Info */}
              <div className="space-y-3">
                <div className="text-[11px] uppercase tracking-[0.08em] text-[#71717A] font-semibold">
                  Basic Details
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">Product Name</label>
                    <input
                      type="text"
                      required
                      value={form.name}
                      onChange={(e) => {
                        const val = e.target.value;
                        patchForm({
                          name: val,
                          ...(modalMode === 'add' && !slugManuallyEdited
                            ? {
                                slug: val
                                  .toLowerCase()
                                  .replace(/[^a-z0-9]+/g, '-')
                                  .replace(/(^-+|-+$)/g, ''),
                              }
                            : {}),
                        });
                      }}
                      placeholder="e.g. 60 UC Global"
                      className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">
                      Subtitle / Short Description (Optional)
                    </label>
                    <input
                      type="text"
                      maxLength={180}
                      value={form.subtitle}
                      onChange={(e) => patchForm({ subtitle: e.target.value })}
                      placeholder="e.g. Global UID · Instant delivery"
                      className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">
                      Slug {modalMode === 'edit' && <span className="text-[#5E626E]">(read-only)</span>}
                    </label>
                    <input
                      type="text"
                      required={modalMode === 'add'}
                      readOnly={modalMode === 'edit'}
                      pattern={modalMode === 'add' ? '[a-z0-9-]+' : undefined}
                      value={form.slug}
                      onChange={(e) => {
                        if (modalMode === 'edit') return;
                        setSlugManuallyEdited(e.target.value.trim().length > 0);
                        patchForm({ slug: e.target.value.toLowerCase() });
                      }}
                      placeholder="pubg-60-uc"
                      className={`w-full h-9 px-3 text-[13px] font-mono border border-[#22242A] rounded-[5px] focus:outline-none ${
                        modalMode === 'edit'
                          ? 'bg-[#0F1013] text-[#71717A] cursor-not-allowed'
                          : 'bg-[#0B0C0E] text-[#F4F4F5] focus:border-[#2563EB]'
                      }`}
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">Category</label>
                    <select
                      required
                      value={form.categoryId}
                      onChange={(e) => patchForm({ categoryId: e.target.value })}
                      className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5]"
                    >
                      {categories.length === 0 && <option value="">Create a category first</option>}
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">
                      Internal Notes (Optional)
                    </label>
                    <textarea
                      rows={2}
                      maxLength={400}
                      value={form.notes}
                      onChange={(e) => patchForm({ notes: e.target.value })}
                      placeholder="Optional note for delivery rules, region restrictions, or supplier reminders."
                      className="w-full px-3 py-2 text-[12.5px] bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB] resize-none"
                    />
                  </div>
                </div>
              </div>

              {/* Pricing, Margins & Live USD -> PKR Calculator */}
              <div className="space-y-3 pt-4 border-t border-[#22242A]">
                <div className="text-[11px] uppercase tracking-[0.08em] text-[#71717A] font-semibold">
                  Pricing &amp; Profit Margin
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">Selling Price (PKR)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="1"
                      required
                      value={form.pricePkr}
                      onChange={(e) => patchForm({ pricePkr: e.target.value })}
                      placeholder="e.g. 2650"
                      className="w-full h-9 px-3 text-[13px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">
                      Min Safety Margin (PKR)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={form.minMarginPkr}
                      onChange={(e) => patchForm({ minMarginPkr: e.target.value })}
                      placeholder="0"
                      className="w-full h-9 px-3 text-[13px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">
                      API Cost (USD)
                      {supplierFallbackCostUsd !== null && !form.apiCostUsd.trim() && (
                        <span className="ml-1.5 text-[10.5px] text-[#60A5FA]">
                          ({editingPkg?.costSupplier}: ${supplierFallbackCostUsd.toFixed(2)})
                        </span>
                      )}
                    </label>
                    <input
                      type="number"
                      step="0.0001"
                      min="0"
                      value={form.apiCostUsd}
                      onChange={(e) => patchForm({ apiCostUsd: e.target.value })}
                      placeholder={
                        supplierFallbackCostUsd !== null
                          ? `Auto: ${supplierFallbackCostUsd.toFixed(2)}`
                          : 'e.g. 0.92'
                      }
                      className="w-full h-9 px-3 text-[13px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">Profit Margin Mode</label>
                    <select
                      value={form.profitMarginMode}
                      onChange={(e) =>
                        patchForm({ profitMarginMode: e.target.value as ProfitMarginMode })
                      }
                      className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5]"
                    >
                      {MARGIN_MODE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {form.profitMarginMode !== 'GLOBAL_RANGE' && (
                    <div>
                      <label className="block text-[12px] text-[#A1A5B0] mb-1">
                        {form.profitMarginMode === 'FIXED_PKR'
                          ? 'Target Profit (PKR)'
                          : 'Target Markup (%)'}
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={form.profitMarginValue}
                        onChange={(e) => patchForm({ profitMarginValue: e.target.value })}
                        placeholder={form.profitMarginMode === 'FIXED_PKR' ? 'e.g. 40' : 'e.g. 12'}
                        className="w-full h-9 px-3 text-[13px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5] placeholder:text-[#5E626E] focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>
                  )}
                  <div className={form.profitMarginMode === 'GLOBAL_RANGE' ? 'sm:col-span-2' : ''}>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">
                      Suggested Price Rounding
                    </label>
                    <div className="flex items-center gap-2">
                      {ROUNDING_STEPS.map((step) => {
                        const active = form.roundingStep === step;
                        return (
                          <button
                            key={step}
                            type="button"
                            onClick={() => patchForm({ roundingStep: step })}
                            className={`flex-1 h-9 text-[12px] font-mono rounded-[5px] border transition-colors ${
                              active
                                ? 'border-[#2563EB] bg-[#2563EB]/15 text-[#93C5FD]'
                                : 'border-[#22242A] bg-[#0B0C0E] text-[#A1A5B0] hover:border-[#343844]'
                            }`}
                          >
                            {step === 1 ? 'Exact (Rs. 1)' : `Nearest Rs. ${step}`}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Live USD -> PKR Pricing Calculator */}
                <div className="rounded-[7px] border border-[#2563EB]/30 bg-[#0B0E14] p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[#93C5FD]">
                      <Calculator className="w-3.5 h-3.5" />
                      Live USD → PKR Calculator
                    </div>
                    <div className="flex items-center gap-1.5">
                      <label className="text-[11px] text-[#8E929E] whitespace-nowrap">
                        Preview Rate:
                      </label>
                      <input
                        type="number"
                        step="0.1"
                        min="1"
                        max="5000"
                        value={previewRate}
                        onChange={(e) => setPreviewRate(e.target.value)}
                        className="w-20 h-7 px-2 text-[11.5px] font-mono tabular-nums bg-[#131417] border border-[#2A2D35] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
                      />
                    </div>
                  </div>

                  {!livePricing.hasCost ? (
                    <p className="text-[11.5px] text-[#8E929E]">
                      Enter an API Cost (USD) above to preview converted PKR cost, suggested selling prices, and live profit margin.
                    </p>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11.5px]">
                        <div className="rounded-[5px] border border-[#22242A] bg-[#131417] px-2.5 py-2">
                          <div className="text-[#8E929E] text-[10.5px]">Converted Cost</div>
                          <div className="font-mono tabular-nums text-[#F4F4F5] font-semibold mt-0.5">
                            Rs. {livePricing.convertedCostPkr?.toLocaleString('en-US', { maximumFractionDigits: 2 })}
                          </div>
                        </div>
                        <div className="rounded-[5px] border border-[#22242A] bg-[#131417] px-2.5 py-2">
                          <div className="text-[#8E929E] text-[10.5px]">Global Range</div>
                          <div className="font-mono tabular-nums text-[#93C5FD] font-semibold mt-0.5">
                            {livePricing.globalMinPkr}–{livePricing.globalMaxPkr}
                          </div>
                        </div>
                        <div className="rounded-[5px] border border-[#22242A] bg-[#131417] px-2.5 py-2">
                          <div className="text-[#8E929E] text-[10.5px]">Target Price</div>
                          <div className="font-mono tabular-nums text-[#F4F4F5] font-semibold mt-0.5">
                            Rs. {livePricing.targetSuggestedPkr?.toLocaleString('en-US')}
                          </div>
                        </div>
                        <div
                          className={`rounded-[5px] border px-2.5 py-2 ${
                            livePricing.health === 'negative'
                              ? 'border-[#EF4444]/45 bg-[#EF4444]/10'
                              : livePricing.health === 'low'
                                ? 'border-[#F59E0B]/45 bg-[#F59E0B]/10'
                                : livePricing.health === 'healthy'
                                  ? 'border-[#10B981]/45 bg-[#10B981]/10'
                                  : 'border-[#22242A] bg-[#131417]'
                          }`}
                        >
                          <div className="text-[#8E929E] text-[10.5px]">Live Profit</div>
                          <div
                            className={`font-mono tabular-nums font-semibold mt-0.5 ${
                              livePricing.health === 'negative'
                                ? 'text-[#FCA5A5]'
                                : livePricing.health === 'low'
                                  ? 'text-[#FCD34D]'
                                  : livePricing.health === 'healthy'
                                    ? 'text-[#6EE7B7]'
                                    : 'text-[#8E929E]'
                            }`}
                          >
                            {livePricing.netProfitPkr !== null
                              ? `${livePricing.netProfitPkr >= 0 ? '+' : ''}Rs. ${livePricing.netProfitPkr.toFixed(0)}${
                                  livePricing.marginPercent !== null
                                    ? ` (${livePricing.marginPercent.toFixed(1)}%)`
                                    : ''
                                }`
                              : '—'}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => patchForm({ pricePkr: String(livePricing.globalMinPkr ?? '') })}
                          className="h-7 px-2.5 text-[11px] font-medium rounded-[4px] border border-[#2A2D35] bg-[#131417] hover:border-[#2563EB] text-[#E4E4E7] transition-colors"
                        >
                          Use Min ({livePricing.globalMinPkr})
                        </button>
                        <button
                          type="button"
                          onClick={() => patchForm({ pricePkr: String(livePricing.globalMidPkr ?? '') })}
                          className="h-7 px-2.5 text-[11px] font-medium rounded-[4px] border border-[#2A2D35] bg-[#131417] hover:border-[#2563EB] text-[#E4E4E7] transition-colors"
                        >
                          Use Mid ({livePricing.globalMidPkr})
                        </button>
                        <button
                          type="button"
                          onClick={() => patchForm({ pricePkr: String(livePricing.globalMaxPkr ?? '') })}
                          className="h-7 px-2.5 text-[11px] font-medium rounded-[4px] border border-[#2A2D35] bg-[#131417] hover:border-[#2563EB] text-[#E4E4E7] transition-colors"
                        >
                          Use Max ({livePricing.globalMaxPkr})
                        </button>
                        {form.profitMarginMode !== 'GLOBAL_RANGE' && (
                          <button
                            type="button"
                            onClick={() =>
                              patchForm({ pricePkr: String(livePricing.targetSuggestedPkr ?? '') })
                            }
                            className="h-7 px-2.5 text-[11px] font-medium rounded-[4px] border border-[#2563EB]/50 bg-[#2563EB]/15 hover:bg-[#2563EB]/25 text-[#93C5FD] transition-colors"
                          >
                            Use Target ({livePricing.targetSuggestedPkr})
                          </button>
                        )}
                      </div>
                      <p className="text-[10.5px] text-[#71717A]">
                        Preview Rate only affects this calculator and never changes the global USD/PKR rate or past order snapshots.
                      </p>
                    </>
                  )}
                </div>
              </div>

              {/* Fulfillment & Routing */}
              <div className="space-y-3 pt-4 border-t border-[#22242A]">
                <div className="text-[11px] uppercase tracking-[0.08em] text-[#71717A] font-semibold">
                  Fulfillment &amp; Supplier Routing
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">Processing Mode</label>
                    <select
                      value={form.routingMode}
                      onChange={(e) => patchForm({ routingMode: e.target.value as RoutingMode })}
                      className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5]"
                    >
                      {ROUTING_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                      {!ROUTING_OPTIONS.some((o) => o.value === form.routingMode) && (
                        <option value={form.routingMode}>{form.routingMode}</option>
                      )}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">Preferred Supplier</label>
                    <select
                      value={form.preferredProvider}
                      onChange={(e) => patchForm({ preferredProvider: e.target.value })}
                      className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5]"
                    >
                      <option value="">None / Auto</option>
                      <option value="RAGNER">Ragner</option>
                      <option value="TH_GAMER">TH Gamers</option>
                      <option value="GORIB">GORIB</option>
                    </select>
                  </div>

                  {form.routingMode === 'AUTO_BEST_PRICE' && (
                    <div className="sm:col-span-2">
                      <label className="block text-[12px] text-[#A1A5B0] mb-1">
                        Price Group for Best Price
                      </label>
                      <select
                        value={form.priceGroupId}
                        onChange={(e) => patchForm({ priceGroupId: e.target.value })}
                        className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5]"
                      >
                        <option value="">None (use manual supplier ref)</option>
                        {priceGroups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name} ({g.items.length} supplier{g.items.length === 1 ? '' : 's'})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="sm:col-span-2">
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">
                      Supplier Code (Optional)
                    </label>
                    <input
                      type="text"
                      value={form.providerRef}
                      onChange={(e) => patchForm({ providerRef: e.target.value })}
                      placeholder="Leave blank for manual"
                      className="w-full h-9 px-3 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5]"
                    />
                  </div>
                </div>
              </div>

              {/* Product Image */}
              <div className="space-y-2 pt-4 border-t border-[#22242A]">
                <div className="flex items-center justify-between">
                  <div className="text-[11px] uppercase tracking-[0.08em] text-[#71717A] font-semibold">
                    Product Image
                  </div>
                  <label className="text-[11.5px] text-[#60A5FA] hover:text-[#93C5FD] cursor-pointer inline-flex items-center gap-1">
                    <Upload className="w-3 h-3" />
                    {uploadingImage ? 'Uploading...' : 'Upload Image'}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      disabled={uploadingImage}
                      onChange={handleImageUpload}
                      className="hidden"
                    />
                  </label>
                </div>
                <input
                  type="url"
                  value={form.imageUrl}
                  onChange={(e) => patchForm({ imageUrl: e.target.value })}
                  placeholder="https://ik.imagekit.io/..."
                  className="w-full h-9 px-3 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5]"
                />
                {form.imageUrl.trim() && (
                  <div className="h-24 rounded-[5px] border border-[#22242A] bg-[#0B0C0E] overflow-hidden relative">
                    <img
                      src={form.imageUrl.trim()}
                      alt="Product preview"
                      className="w-full h-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => patchForm({ imageUrl: '' })}
                      className="absolute top-1.5 right-1.5 w-6 h-6 rounded-[4px] bg-black/75 text-white flex items-center justify-center hover:bg-black"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {/* UI-Friendly Toggle Switches (No Raw Checkboxes) */}
              <div className="space-y-2.5 pt-4 border-t border-[#22242A]">
                <div className="text-[11px] uppercase tracking-[0.08em] text-[#71717A] font-semibold">
                  Product Settings
                </div>

                <ToggleSwitchCard
                  icon={<CheckCircle2 className="w-4 h-4" />}
                  title="In Stock & Available"
                  description="Show this product as available for customers to buy right now."
                  checked={form.isAvailable}
                  accent="emerald"
                  onChange={(checked) => patchForm({ isAvailable: checked })}
                />

                <ToggleSwitchCard
                  icon={<Ticket className="w-4 h-4" />}
                  title="Redeem Code / Voucher (No UID)"
                  description="Customers do not enter a Player ID. Returns redeem code(s) directly in Orders."
                  checked={!form.requiresPlayerId}
                  onChange={(isRedeem) => {
                    patchForm({
                      requiresPlayerId: !isRedeem,
                      ...(isRedeem
                        ? { allowBulkIds: false, enableNameVerification: false, receiptType: 'NONE' }
                        : {}),
                    });
                  }}
                />

                <ToggleSwitchCard
                  icon={<ShieldCheck className="w-4 h-4" />}
                  title="Player Name Verification"
                  description="Check the player nickname via Ragner before submitting an order."
                  checked={form.requiresPlayerId && form.enableNameVerification}
                  disabled={!form.requiresPlayerId}
                  onChange={(checked) => patchForm({ enableNameVerification: checked })}
                />

                <ToggleSwitchCard
                  icon={<Layers className="w-4 h-4" />}
                  title="Allow Bulk Player IDs"
                  description="Let customers add multiple Player IDs at once during checkout."
                  checked={form.requiresPlayerId && form.allowBulkIds}
                  disabled={!form.requiresPlayerId}
                  accent="amber"
                  onChange={(checked) => patchForm({ allowBulkIds: checked })}
                />
              </div>

              {/* Receipt Type Selection */}
              <div className="space-y-2.5 pt-4 border-t border-[#22242A]">
                <div>
                  <div className="text-[11px] uppercase tracking-[0.08em] text-[#71717A] font-semibold flex items-center gap-1.5">
                    <ReceiptText className="w-3.5 h-3.5" />
                    Order Receipt Template
                  </div>
                  <p className="text-[11px] text-[#8E929E] mt-0.5">
                    Generated only when the customer clicks &ldquo;Get Receipt&rdquo; on a completed order. Order ID &amp; time are locked to when the order completed.
                  </p>
                </div>

                <ReceiptTypeSelector
                  value={form.requiresPlayerId ? form.receiptType : 'NONE'}
                  disabled={!form.requiresPlayerId}
                  onChange={(receiptType) => patchForm({ receiptType })}
                />

                {form.requiresPlayerId && form.receiptType !== 'NONE' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    {form.receiptType === 'ORDER_CARD_SG' ? (
                      <div>
                        <label className="block text-[11.5px] text-[#A1A5B0] mb-1">
                          Product Name on Receipt (Optional)
                        </label>
                        <input
                          type="text"
                          maxLength={120}
                          value={form.receiptProductName}
                          onChange={(e) => patchForm({ receiptProductName: e.target.value })}
                          placeholder="e.g. Prime (1 Month)"
                          className="w-full h-9 px-3 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5] placeholder:text-[#5E626E]"
                        />
                      </div>
                    ) : (
                      <div>
                        <label className="block text-[11.5px] text-[#A1A5B0] mb-1">
                          Base UC Amount (Optional)
                        </label>
                        <input
                          type="number"
                          min="1"
                          step="1"
                          value={form.receiptUcAmount}
                          onChange={(e) => patchForm({ receiptUcAmount: e.target.value })}
                          placeholder="Auto from name (e.g. 60, 300, 600)"
                          className="w-full h-9 px-3 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5] placeholder:text-[#5E626E]"
                        />
                      </div>
                    )}
                    <div>
                      <label className="block text-[11.5px] text-[#A1A5B0] mb-1">
                        Game Title on Receipt
                      </label>
                      <input
                        type="text"
                        maxLength={60}
                        value={form.receiptGameTitle}
                        onChange={(e) => patchForm({ receiptGameTitle: e.target.value })}
                        placeholder="PUBG MOBILE"
                        className="w-full h-9 px-3 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5] placeholder:text-[#5E626E]"
                      />
                    </div>
                    {form.receiptType === 'ORDER_CARD_SG' && (
                      <div className="sm:col-span-2">
                        <label className="block text-[11.5px] text-[#A1A5B0] mb-1">
                          VIP Points on Receipt (Optional)
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={form.receiptVipPoints}
                          onChange={(e) => patchForm({ receiptVipPoints: e.target.value })}
                          placeholder="Leave blank to hide (e.g. 50, 100, 150)"
                          className="w-full h-9 px-3 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[5px] text-[#F4F4F5] placeholder:text-[#5E626E]"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>

              {modalError && (
                <div className="px-3.5 py-2.5 rounded-[5px] border border-[#EF4444]/40 bg-[#EF4444]/10 text-[12px] text-[#FCA5A5]">
                  {modalError}
                </div>
              )}

              {/* Sticky Footer */}
              <div className="pt-3 border-t border-[#22242A] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={closeModal}
                  disabled={submitting}
                  className="h-9 px-3.5 text-[12.5px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[5px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || uploadingImage || categories.length === 0}
                  className="h-9 px-4 text-[12.5px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[5px] disabled:opacity-50"
                >
                  {submitting
                    ? modalMode === 'add'
                      ? 'Adding...'
                      : 'Saving...'
                    : modalMode === 'add'
                      ? 'Add Product'
                      : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <PlaceDirectOrderModal
        open={directOrderModal.open}
        packages={packages}
        initialPackage={directOrderModal.pkg}
        onClose={() => setDirectOrderModal({ open: false, pkg: null })}
        onSuccess={(msg) => onNotify('success', msg)}
        onError={(msg) => onNotify('error', msg)}
      />
    </section>
  );
}
