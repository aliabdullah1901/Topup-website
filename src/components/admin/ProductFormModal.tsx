import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import {
  Calculator,
  CheckCircle2,
  Layers,
  ReceiptText,
  ShieldCheck,
  Ticket,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, ApiError } from '../../lib/api';
import { computeLivePricingPreview } from '../../lib/pricing';
import type {
  AdminCategory,
  AdminPackage,
  PriceGroupRecord,
  ProfitMarginMode,
  ProviderCode,
  RoutingMode,
  SyncedProviderItem,
} from '../../types/portal';
import {
  PRODUCT_RECEIPT_TYPE_OPTIONS,
  type ProductReceiptType,
} from '../../types/receipt';

export interface ProductFormModalProps {
  open: boolean;
  mode: 'add' | 'edit';
  editingPkg?: AdminPackage | null;
  syncedItem?: SyncedProviderItem | null;
  categories: AdminCategory[];
  priceGroups: PriceGroupRecord[];
  usdToPkrRate: number;
  targetProfitMinPkr: number;
  targetProfitMaxPkr: number;
  onClose: () => void;
  onSaved: (message: string) => Promise<void> | void;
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
  visibilityMode: 'PUBLIC' | 'ADMIN_ONLY_TEMP';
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

export const PRODUCT_ROUTING_OPTIONS: Array<{ value: RoutingMode; label: string }> = [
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

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-+|-+$)/g, '');
}

function getSyncedCostUsd(item: SyncedProviderItem): number | null {
  if (item.costExactUsd) {
    const exact = Number(item.costExactUsd);
    if (Number.isFinite(exact) && exact > 0) return exact;
  }
  if (typeof item.effectiveCostUsd === 'number' && Number.isFinite(item.effectiveCostUsd) && item.effectiveCostUsd > 0) {
    return item.effectiveCostUsd / 100;
  }
  return null;
}

function buildInitialForm(params: {
  mode: 'add' | 'edit';
  editingPkg?: AdminPackage | null;
  syncedItem?: SyncedProviderItem | null;
  categories: AdminCategory[];
  priceGroups: PriceGroupRecord[];
}): ProductFormState {
  const { mode, editingPkg, syncedItem, categories, priceGroups } = params;
  const defaultCatId = categories[0]?.id || '';

  if (mode === 'edit' && editingPkg) {
    const linkedGroupId =
      editingPkg.priceGroupId ||
      priceGroups.find((g) => g.linkedPackageId === editingPkg.id)?.id ||
      '';
    return {
      name: editingPkg.name,
      subtitle: editingPkg.subtitle || '',
      slug: editingPkg.slug,
      categoryId: editingPkg.categoryId || defaultCatId,
      notes: editingPkg.notes || '',
      pricePkr: (editingPkg.price / 100).toFixed(editingPkg.price % 100 === 0 ? 0 : 2),
      minMarginPkr: ((editingPkg.minMarginCents || 0) / 100).toFixed(
        (editingPkg.minMarginCents || 0) % 100 === 0 ? 0 : 2
      ),
      apiCostUsd:
        typeof editingPkg.manualApiCostUsd === 'number' && editingPkg.manualApiCostUsd > 0
          ? String(editingPkg.manualApiCostUsd)
          : '',
      profitMarginMode: editingPkg.profitMarginMode || 'GLOBAL_RANGE',
      profitMarginValue:
        typeof editingPkg.profitMarginValue === 'number' && Number.isFinite(editingPkg.profitMarginValue)
          ? String(editingPkg.profitMarginValue)
          : '',
      roundingStep:
        editingPkg.roundingStep === 5 || editingPkg.roundingStep === 10 ? editingPkg.roundingStep : 1,
      imageUrl: editingPkg.imageUrl || '',
      isAvailable: editingPkg.isAvailable,
      visibilityMode: editingPkg.visibilityMode === 'ADMIN_ONLY_TEMP' ? 'ADMIN_ONLY_TEMP' : 'PUBLIC',
      requiresPlayerId: editingPkg.requiresPlayerId !== false,
      allowBulkIds: Boolean(editingPkg.allowBulkIds),
      enableNameVerification: editingPkg.enableNameVerification !== false,
      routingMode: editingPkg.routingMode,
      priceGroupId: linkedGroupId,
      preferredProvider: editingPkg.preferredProvider || '',
      providerRef: editingPkg.providerRef || '',
      receiptType: (editingPkg.receiptType as ProductReceiptType) || 'NONE',
      receiptUcAmount:
        typeof editingPkg.receiptUcAmount === 'number' && editingPkg.receiptUcAmount > 0
          ? String(editingPkg.receiptUcAmount)
          : '',
      receiptGameTitle: editingPkg.receiptGameTitle || 'PUBG MOBILE',
      receiptProductName: editingPkg.receiptProductName || '',
      receiptVipPoints:
        typeof editingPkg.receiptVipPoints === 'number' && editingPkg.receiptVipPoints > 0
          ? String(editingPkg.receiptVipPoints)
          : '',
    };
  }

  if (syncedItem) {
    const costUsd = getSyncedCostUsd(syncedItem);
    return {
      name: syncedItem.title,
      subtitle: '',
      slug: slugify(syncedItem.title),
      categoryId: defaultCatId,
      notes: '',
      pricePkr: '',
      minMarginPkr: '0',
      apiCostUsd: costUsd !== null ? String(Number(costUsd.toFixed(4))) : '',
      profitMarginMode: 'GLOBAL_RANGE',
      profitMarginValue: '',
      roundingStep: 1,
      imageUrl: '',
      isAvailable: true,
      visibilityMode: 'PUBLIC',
      requiresPlayerId: true,
      allowBulkIds: false,
      enableNameVerification: true,
      routingMode: 'AUTO_PROVIDER',
      priceGroupId: '',
      preferredProvider: syncedItem.provider,
      providerRef: syncedItem.externalSkuOrPid,
      receiptType: 'NONE',
      receiptUcAmount: '',
      receiptGameTitle: 'PUBG MOBILE',
      receiptProductName: '',
      receiptVipPoints: '',
    };
  }

  return {
    name: '',
    subtitle: '',
    slug: '',
    categoryId: defaultCatId,
    notes: '',
    pricePkr: '',
    minMarginPkr: '0',
    apiCostUsd: '',
    profitMarginMode: 'GLOBAL_RANGE',
    profitMarginValue: '',
    roundingStep: 1,
    imageUrl: '',
    isAvailable: true,
    visibilityMode: 'PUBLIC',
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

export function ProductFormModal({
  open,
  mode,
  editingPkg = null,
  syncedItem = null,
  categories,
  priceGroups,
  usdToPkrRate,
  targetProfitMinPkr,
  targetProfitMaxPkr,
  onClose,
  onSaved,
  onNotify,
}: ProductFormModalProps) {
  const [form, setForm] = useState<ProductFormState>(() =>
    buildInitialForm({ mode, editingPkg, syncedItem, categories, priceGroups })
  );
  const [previewRate, setPreviewRate] = useState<string>(String(usdToPkrRate || 292));
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(mode === 'edit');
  const [modalError, setModalError] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(buildInitialForm({ mode, editingPkg, syncedItem, categories, priceGroups }));
    setPreviewRate(String(usdToPkrRate || 292));
    setSlugManuallyEdited(mode === 'edit');
    setModalError(null);
  }, [open, mode, editingPkg, syncedItem, categories, priceGroups, usdToPkrRate]);

  function patchForm(patch: Partial<ProductFormState>) {
    setModalError(null);
    setForm((prev) => ({ ...prev, ...patch }));
  }

  function handleClose() {
    if (submitting) return;
    onClose();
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

  const supplierFallbackCostUsd =
    mode === 'edit' &&
    editingPkg?.costSupplier &&
    typeof editingPkg.apiCostUsd === 'number' &&
    editingPkg.apiCostUsd > 0
      ? editingPkg.apiCostUsd
      : syncedItem
        ? getSyncedCostUsd(syncedItem)
        : null;

  const livePricing = useMemo(() => {
    const manualCostRaw = form.apiCostUsd.trim();
    const parsedManual = manualCostRaw ? Number(manualCostRaw) : null;
    const effectiveCostUsd =
      parsedManual !== null && Number.isFinite(parsedManual) && parsedManual > 0
        ? parsedManual
        : supplierFallbackCostUsd;
    const parsedPreviewRate = Number(previewRate);
    const effectiveRate =
      Number.isFinite(parsedPreviewRate) && parsedPreviewRate > 0
        ? parsedPreviewRate
        : Number.isFinite(usdToPkrRate) && usdToPkrRate > 0
          ? usdToPkrRate
          : 292;
    const parsedMarginVal = form.profitMarginValue.trim() ? Number(form.profitMarginValue) : null;
    const parsedSalePrice = form.pricePkr.trim() ? Number(form.pricePkr) : null;

    return computeLivePricingPreview({
      apiCostUsd: effectiveCostUsd,
      usdToPkrRate: effectiveRate,
      targetProfitMinPkr: Number.isFinite(targetProfitMinPkr) && targetProfitMinPkr >= 0 ? targetProfitMinPkr : 20,
      targetProfitMaxPkr: Number.isFinite(targetProfitMaxPkr) && targetProfitMaxPkr >= 0 ? targetProfitMaxPkr : 30,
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
    usdToPkrRate,
    targetProfitMinPkr,
    targetProfitMaxPkr,
    supplierFallbackCostUsd,
  ]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setModalError(null);
    const priceNum = Number(form.pricePkr);
    const marginNum = Number(form.minMarginPkr || '0');
    if (!form.name.trim() || form.name.trim().length < 2) {
      setModalError('Enter a product name (at least 2 characters).');
      return;
    }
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
      setModalError('Cost Price (USD) must be a valid non-negative number.');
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

    const normalizedSlug = slugify(form.slug || form.name);
    if (mode === 'add' && !normalizedSlug) {
      setModalError('Enter a valid product slug (letters, numbers, and hyphens).');
      return;
    }

    const effectiveReceiptType: ProductReceiptType = form.requiresPlayerId
      ? form.receiptType
      : 'NONE';
    const targetGroupId =
      form.routingMode === 'AUTO_BEST_PRICE' ? (form.priceGroupId || null) : null;
    const costUsdToSave =
      parsedApiCostUsd !== null ? Number(parsedApiCostUsd.toFixed(4)) : null;

    const sharedPayload = {
      name: form.name.trim(),
      subtitle: form.subtitle.trim(),
      notes: form.notes.trim(),
      categoryId: form.categoryId,
      price: Math.round(priceNum * 100),
      imageUrl: form.imageUrl.trim(),
      minMarginCents: Math.max(0, Math.round(marginNum * 100)),
      apiCostUsd: costUsdToSave,
      profitMarginMode: form.profitMarginMode,
      profitMarginValue:
        parsedProfitMarginValue !== null ? Number(parsedProfitMarginValue.toFixed(2)) : null,
      roundingStep: form.roundingStep,
      isAvailable: form.isAvailable,
      visibilityMode: form.visibilityMode,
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
      let message = '';
      if (mode === 'add' && syncedItem) {
        const pubRes = await apiFetch<{ packageId?: string }>('/api/v1/admin/catalog/publish', {
          method: 'POST',
          body: JSON.stringify({
            ...sharedPayload,
            provider: syncedItem.provider,
            externalSkuOrPid: form.providerRef.trim() || syncedItem.externalSkuOrPid,
            slug: normalizedSlug,
            preferredProvider:
              form.routingMode === 'AUTO_PROVIDER'
                ? ((form.preferredProvider || syncedItem.provider) as ProviderCode)
                : ((form.preferredProvider || syncedItem.provider) as ProviderCode),
          }),
        });
        if (targetGroupId && pubRes.packageId) {
          await apiFetch(`/api/v1/admin/price-groups/${targetGroupId}/apply-best-price`, {
            method: 'POST',
            body: JSON.stringify({ mode: 'EXISTING', packageId: pubRes.packageId }),
          });
        }
        message = `Added "${form.name.trim()}" to store.`;
      } else if (mode === 'add') {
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
        message = `Added "${form.name.trim()}" to store.`;
      } else if (mode === 'edit' && editingPkg) {
        const patchRes = await apiFetch<{ package?: { priceGroupId?: string | null } }>(
          `/api/v1/admin/packages/${encodeURIComponent(editingPkg.id)}`,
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
        message = `Saved changes to "${form.name.trim()}".`;
      }

      onClose();
      await onSaved(message);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Failed to save product.';
      setModalError(msg);
      onNotify('error', msg);
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-3 sm:p-4 overflow-x-clip">
      <div className="w-full max-w-[640px] bg-[#131417] border border-[#22242A] rounded-[8px] max-h-[92dvh] flex flex-col overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#22242A] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold text-[#F4F4F5] truncate">
              {mode === 'add' ? 'Add Product' : `Edit Product — ${editingPkg?.name || ''}`}
            </h3>
            <p className="text-[11.5px] text-[#8E929E] mt-0.5">
              Configure product details, USD→PKR pricing, profit margins, routing, and receipt format.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close product modal"
            className="w-7 h-7 rounded-[4px] text-[#8E929E] hover:text-[#F4F4F5] hover:bg-[#1E2026] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto overflow-x-clip flex-1 min-h-0 p-4 sm:p-5 space-y-5">
          {categories.length === 0 && (
            <div className="p-3 rounded-[5px] border border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[12px] text-[#FBBF24]">
              No store categories exist yet. Create a category first so this product appears on the storefront.
            </div>
          )}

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
                      ...(mode === 'add' && !slugManuallyEdited ? { slug: slugify(val) } : {}),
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
                  Slug {mode === 'edit' && <span className="text-[#5E626E]">(read-only)</span>}
                </label>
                <input
                  type="text"
                  required={mode === 'add'}
                  readOnly={mode === 'edit'}
                  pattern={mode === 'add' ? '[a-z0-9-]+' : undefined}
                  value={form.slug}
                  onChange={(e) => {
                    if (mode === 'edit') return;
                    setSlugManuallyEdited(e.target.value.trim().length > 0);
                    patchForm({ slug: e.target.value.toLowerCase() });
                  }}
                  placeholder="pubg-60-uc"
                  className={`w-full h-9 px-3 text-[13px] font-mono border border-[#22242A] rounded-[5px] focus:outline-none ${
                    mode === 'edit'
                      ? 'bg-[#0F1013] text-[#71717A] cursor-not-allowed'
                      : 'bg-[#0B0C0E] text-[#F4F4F5] focus:border-[#2563EB]'
                  }`}
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Category / Game</label>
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
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Sale Price (PKR)</label>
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
                  Cost Price (USD)
                  {supplierFallbackCostUsd !== null && !form.apiCostUsd.trim() && (
                    <span className="ml-1.5 text-[10.5px] text-[#60A5FA]">
                      ({editingPkg?.costSupplier || syncedItem?.provider}: ${supplierFallbackCostUsd.toFixed(2)})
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
                  Enter a Cost Price (USD) above to preview auto-calculated Cost Price (PKR), suggested margin prices, and live Net Profit (PKR).
                </p>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11.5px]">
                    <div className="rounded-[5px] border border-[#22242A] bg-[#131417] px-2.5 py-2">
                      <div className="text-[#8E929E] text-[10.5px]">Cost Price (PKR)</div>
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
                      <div className="text-[#8E929E] text-[10.5px]">Net Profit (PKR)</div>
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
                  {PRODUCT_ROUTING_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                  {!PRODUCT_ROUTING_OPTIONS.some((o) => o.value === form.routingMode) && (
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
                  Supplier SKU / Pack ID (Optional)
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

          {/* Toggle Switches */}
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
              icon={<ShieldCheck className="w-4 h-4" />}
              title="Admin Direct Only (Hidden from Storefront)"
              description="Restrict this item to the Admin Direct tab only. Excluded from public catalog, counts, and checkout."
              checked={form.visibilityMode === 'ADMIN_ONLY_TEMP'}
              accent="amber"
              onChange={(adminOnly) =>
                patchForm({ visibilityMode: adminOnly ? 'ADMIN_ONLY_TEMP' : 'PUBLIC' })
              }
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

          {/* Footer */}
          <div className="pt-3 border-t border-[#22242A] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleClose}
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
                ? mode === 'add'
                  ? 'Adding...'
                  : 'Saving...'
                : mode === 'add'
                  ? 'Add Product'
                  : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
