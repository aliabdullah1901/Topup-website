import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { apiFetch, ApiError } from '../../lib/api';
import type { AdminCategory, CategoryMode } from '../../types/portal';
import { StatusTag } from '../StatusTag';

interface AdminCategoriesProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

const SUGGESTED_CATEGORIES: Array<{ name: string; slug: string; mode: CategoryMode }> = [
  { name: 'Offers', slug: 'OFFERS', mode: 'MIXED' },
  { name: 'Growth Packs', slug: 'GROWTH_PACKS', mode: 'MIXED' },
  { name: 'Prime', slug: 'PRIME', mode: 'AUTO' },
  { name: 'Prime Plus', slug: 'PRIME_PLUS', mode: 'AUTO' },
  { name: 'UC Web', slug: 'UC_WEB', mode: 'AUTO' },
  { name: 'UC Card / Vouchers', slug: 'UC_CARD_VOUCHERS', mode: 'AUTO' },
  { name: 'Huawei Login UC', slug: 'HUAWEI_LOGIN_UC', mode: 'MANUAL' },
];

export function AdminCategories({ onNotify }: AdminCategoriesProps) {
  const [categories, setCategories] = useState<AdminCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addingPreset, setAddingPreset] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AdminCategory | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [sortOrder, setSortOrder] = useState('10');
  const [mode, setMode] = useState<CategoryMode>('AUTO');
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadCategories = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ categories: AdminCategory[] }>('/api/v1/admin/categories');
      setCategories(res.categories);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to load categories.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadCategories();
  }, [loadCategories]);

  function openCreate() {
    setEditing(null);
    setName('');
    setSlug('');
    setSortOrder(String((categories.length + 1) * 10));
    setMode('AUTO');
    setIsActive(true);
    setModalOpen(true);
  }

  function openEdit(cat: AdminCategory) {
    setEditing(cat);
    setName(cat.name);
    setSlug(cat.slug);
    setSortOrder(String(cat.sortOrder));
    setMode(cat.mode);
    setIsActive(cat.isActive);
    setModalOpen(true);
  }

  async function quickAdd(preset: { name: string; slug: string; mode: CategoryMode }) {
    setAddingPreset(preset.slug);
    try {
      await apiFetch('/api/v1/admin/categories', {
        method: 'POST',
        body: JSON.stringify({
          name: preset.name,
          slug: preset.slug,
          sortOrder: (categories.length + 1) * 10,
          mode: preset.mode,
          isActive: true,
        }),
      });
      onNotify('success', `Added section "${preset.name}".`);
      await loadCategories();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to add section.');
    } finally {
      setAddingPreset(null);
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    const orderNum = Number(sortOrder);
    if (!Number.isInteger(orderNum) || orderNum < 0) {
      onNotify('error', 'Sort order must be a non-negative integer.');
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        await apiFetch(`/api/v1/admin/categories/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: name.trim(),
            slug: slug.trim().toUpperCase(),
            sortOrder: orderNum,
            mode,
            isActive,
          }),
        });
        onNotify('success', `Updated "${name.trim()}".`);
      } else {
        await apiFetch('/api/v1/admin/categories', {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim(),
            slug: slug.trim().toUpperCase(),
            sortOrder: orderNum,
            mode,
            isActive,
          }),
        });
        onNotify('success', `Created "${name.trim()}".`);
      }
      setModalOpen(false);
      await loadCategories();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to save category.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(cat: AdminCategory) {
    setBusyId(cat.id);
    try {
      await apiFetch(`/api/v1/admin/categories/${cat.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !cat.isActive }),
      });
      onNotify('success', `${cat.name} ${!cat.isActive ? 'shown' : 'hidden'}.`);
      await loadCategories();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to update category.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(cat: AdminCategory) {
    setBusyId(cat.id);
    try {
      await apiFetch(`/api/v1/admin/categories/${cat.id}`, {
        method: 'DELETE',
      });
      onNotify('success', `Deleted "${cat.name}".`);
      await loadCategories();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Cannot delete category.');
    } finally {
      setBusyId(null);
    }
  }

  const existingSlugs = new Set(categories.map((c) => c.slug.toUpperCase()));
  const remainingPresets = SUGGESTED_CATEGORIES.filter((p) => !existingSlugs.has(p.slug));

  return (
    <div className="space-y-4">
      {remainingPresets.length > 0 && (
        <section className="bg-[#131417] border border-[#22242A] rounded-[6px] p-4">
          <div className="text-[12px] font-medium text-[#A1A5B0] mb-2.5">
            Quick-add store sections
          </div>
          <div className="flex flex-wrap gap-2">
            {remainingPresets.map((preset) => (
              <button
                key={preset.slug}
                type="button"
                disabled={addingPreset !== null}
                onClick={() => quickAdd(preset)}
                className="h-8 px-3 text-[12px] text-[#D4D6DC] hover:text-white bg-[#0B0C0E] hover:bg-[#1A1C21] border border-[#22242A] rounded-[4px] inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <Plus className="w-3 h-3 text-[#60A5FA]" />
                {addingPreset === preset.slug ? 'Adding...' : preset.name}
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
        <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-semibold text-[#F4F4F5]">Store Categories ({categories.length})</h2>
            <p className="text-[12px] text-[#8E929E] mt-0.5">
              Zero by default until you add sections. Active sections appear in order inside the customer store.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => loadCategories()}
              className="h-8 px-2.5 text-[12px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[4px] flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
            <button
              type="button"
              onClick={openCreate}
              className="h-8 px-3 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              New Category
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#22242A] text-[11px] font-medium text-[#8E929E]">
                <th className="py-2.5 px-4">Order</th>
                <th className="py-2.5 px-3">Section Name</th>
                <th className="py-2.5 px-3">Slug</th>
                <th className="py-2.5 px-3">Mode</th>
                <th className="py-2.5 px-3 text-right">Products</th>
                <th className="py-2.5 px-3">Visibility</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#22242A] text-[13px]">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-[#8E929E]">
                    Loading categories...
                  </td>
                </tr>
              ) : categories.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-[#8E929E]">
                    No categories yet. Use quick-add above or create a custom section.
                  </td>
                </tr>
              ) : (
                categories.map((cat) => (
                  <tr key={cat.id} className="hover:bg-[#1A1C21]">
                    <td className="py-2.5 px-4 font-mono tabular-nums text-[#8E929E]">{cat.sortOrder}</td>
                    <td className="py-2.5 px-3 font-medium text-[#F4F4F5]">{cat.name}</td>
                    <td className="py-2.5 px-3 font-mono text-[12px] text-[#8E929E]">{cat.slug}</td>
                    <td className="py-2.5 px-3">
                      <StatusTag
                        label={cat.mode === 'AUTO' ? 'Automatic' : cat.mode === 'MANUAL' ? 'Manual' : 'Mixed'}
                        tone={cat.mode === 'AUTO' ? 'accent' : cat.mode === 'MANUAL' ? 'warning' : 'neutral'}
                      />
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#D4D6DC]">
                      {cat.productCount}
                    </td>
                    <td className="py-2.5 px-3">
                      <button
                        type="button"
                        disabled={busyId === cat.id}
                        onClick={() => handleToggleActive(cat)}
                      >
                        <StatusTag
                          label={cat.isActive ? 'Visible' : 'Hidden'}
                          tone={cat.isActive ? 'success' : 'neutral'}
                        />
                      </button>
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEdit(cat)}
                          className="h-7 px-2 text-[11px] border border-[#22242A] text-[#A1A5B0] hover:text-[#F4F4F5] rounded-[4px] inline-flex items-center gap-1"
                        >
                          <Pencil className="w-3 h-3" />
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={busyId === cat.id || cat.productCount > 0}
                          title={
                            cat.productCount > 0
                              ? 'Move or delete products in this category first'
                              : 'Delete category'
                          }
                          onClick={() => handleDelete(cat)}
                          className="h-7 px-2 text-[11px] border border-[#EF4444]/35 text-[#F87171] hover:bg-[#EF4444]/10 disabled:opacity-35 rounded-[4px] inline-flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {modalOpen && (
          <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
            <div className="w-full max-w-[420px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5">
              <h3 className="text-[14px] font-semibold text-[#F4F4F5] mb-4">
                {editing ? `Edit Category: ${editing.name}` : 'Create Category'}
              </h3>
              <form onSubmit={handleSave} className="space-y-3">
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Display Name</label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={name}
                    onChange={(e) => {
                      const val = e.target.value;
                      setName(val);
                      if (!editing && !slug) {
                        setSlug(
                          val
                            .toUpperCase()
                            .replace(/[^A-Z0-9]+/g, '_')
                            .replace(/(^_|_$)/g, '')
                        );
                      }
                    }}
                    placeholder="e.g. Growth Packs"
                    className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">Slug</label>
                    <input
                      type="text"
                      required
                      pattern="[A-Za-z0-9_-]+"
                      value={slug}
                      onChange={(e) => setSlug(e.target.value)}
                      placeholder="GROWTH_PACKS"
                      className="w-full h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">Sort Order</label>
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      required
                      value={sortOrder}
                      onChange={(e) => setSortOrder(e.target.value)}
                      className="w-full h-9 px-3 text-[13px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">Fulfillment Mode</label>
                    <select
                      value={mode}
                      onChange={(e) => setMode(e.target.value as CategoryMode)}
                      className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                    >
                      <option value="AUTO">Automatic</option>
                      <option value="MANUAL">Manual</option>
                      <option value="MIXED">Mixed</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[12px] text-[#A1A5B0] mb-1">Store Visibility</label>
                    <button
                      type="button"
                      onClick={() => setIsActive(!isActive)}
                      className={`w-full h-9 px-3 text-[13px] rounded-[4px] border text-left ${
                        isActive
                          ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[#4ADE80]'
                          : 'border-[#22242A] bg-[#0B0C0E] text-[#8E929E]'
                      }`}
                    >
                      {isActive ? 'Visible' : 'Hidden'}
                    </button>
                  </div>
                </div>

                <div className="pt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="h-8 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="h-8 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px]"
                  >
                    {saving ? 'Saving...' : editing ? 'Save Changes' : 'Create'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
