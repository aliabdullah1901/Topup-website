import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Clock,
  Info,
  PauseCircle,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch, ApiError } from '../../lib/api';
import type {
  AdminPackage,
  ManualNoticeItem,
  ManualNoticeLevel,
  ManualNoticesConfig,
} from '../../types/portal';

interface AdminManualNoticesProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

const LEVEL_META: Record<
  ManualNoticeLevel,
  { label: string; desc: string; icon: typeof Info; color: string; bg: string }
> = {
  INFO: {
    label: 'Info',
    desc: 'General announcement. Ordering remains open.',
    icon: Info,
    color: 'text-[#60A5FA]',
    bg: 'border-[#2563EB]/40 bg-[#2563EB]/10',
  },
  DELAY: {
    label: 'Delay',
    desc: 'Heads-up about slower processing. Ordering remains open.',
    icon: Clock,
    color: 'text-[#FBBF24]',
    bg: 'border-[#F59E0B]/40 bg-[#F59E0B]/10',
  },
  PAUSED: {
    label: 'Paused',
    desc: 'Blocks new orders for tagged packs (or all packs if global).',
    icon: PauseCircle,
    color: 'text-[#F87171]',
    bg: 'border-[#EF4444]/40 bg-[#EF4444]/10',
  },
};

function generateNoticeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `notice_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `notice_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function AdminManualNotices({ onNotify }: AdminManualNoticesProps) {
  const [config, setConfig] = useState<ManualNoticesConfig>({
    enabled: false,
    items: [],
    updatedBy: 'SYSTEM',
    updatedAt: '',
  });
  const [packages, setPackages] = useState<AdminPackage[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Add / edit form state
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [level, setLevel] = useState<ManualNoticeLevel>('INFO');
  const [selectedPackIds, setSelectedPackIds] = useState<string[]>([]);
  const [packSearch, setPackSearch] = useState('');
  const [active, setActive] = useState(true);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [noticesRes, pkgsRes] = await Promise.all([
        apiFetch<ManualNoticesConfig>('/api/v1/admin/notices'),
        apiFetch<{ packages: AdminPackage[] }>('/api/v1/admin/packages'),
      ]);
      setConfig({
        enabled: Boolean(noticesRes.enabled),
        items: Array.isArray(noticesRes.items) ? noticesRes.items : [],
        updatedBy: noticesRes.updatedBy || 'SYSTEM',
        updatedAt: noticesRes.updatedAt || '',
      });
      setPackages(Array.isArray(pkgsRes.packages) ? pkgsRes.packages : []);
    } catch (err) {
      if (err instanceof ApiError && err.status !== 401 && err.status !== 403) {
        onNotify('error', err.message);
      }
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const packNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of packages) {
      map.set(p.id, p.name);
    }
    return map;
  }, [packages]);

  const filteredPackages = useMemo(() => {
    const q = packSearch.trim().toLowerCase();
    if (!q) return packages;
    return packages.filter(
      (p) => p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q)
    );
  }, [packages, packSearch]);

  async function persistNotices(nextEnabled: boolean, nextItems: ManualNoticeItem[], successMsg: string) {
    setSaving(true);
    try {
      const res = await apiFetch<ManualNoticesConfig>('/api/v1/admin/notices', {
        method: 'PUT',
        body: JSON.stringify({
          enabled: nextEnabled,
          items: nextItems.map((item) => ({
            id: item.id,
            title: item.title,
            message: item.message,
            level: item.level,
            packIds: item.packIds && item.packIds.length > 0 ? item.packIds : undefined,
            active: item.active,
            updatedAt: item.updatedAt,
          })),
        }),
      });
      setConfig(res);
      window.dispatchEvent(new Event('candy:notices-updated'));
      onNotify('success', successMsg);
      return true;
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to save manual notices.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  function resetForm() {
    setFormOpen(false);
    setEditingId(null);
    setTitle('');
    setMessage('');
    setLevel('INFO');
    setSelectedPackIds([]);
    setPackSearch('');
    setActive(true);
  }

  function openNewForm() {
    resetForm();
    setFormOpen(true);
  }

  function openEditForm(item: ManualNoticeItem) {
    setEditingId(item.id);
    setTitle(item.title);
    setMessage(item.message);
    setLevel(item.level);
    setSelectedPackIds(item.packIds ? [...item.packIds] : []);
    setPackSearch('');
    setActive(item.active);
    setFormOpen(true);
  }

  function togglePackSelection(packId: string) {
    setSelectedPackIds((prev) =>
      prev.includes(packId) ? prev.filter((id) => id !== packId) : [...prev, packId]
    );
  }

  async function handleSaveForm(e: FormEvent) {
    e.preventDefault();
    const cleanTitle = title.trim();
    const cleanMessage = message.trim();
    if (cleanTitle.length < 2 || cleanMessage.length < 2) {
      onNotify('error', 'Enter both a title and message (minimum 2 characters each).');
      return;
    }

    const now = new Date().toISOString();
    const nextItem: ManualNoticeItem = {
      id: editingId || generateNoticeId(),
      title: cleanTitle,
      message: cleanMessage,
      level,
      ...(selectedPackIds.length > 0 ? { packIds: selectedPackIds } : {}),
      active,
      updatedAt: now,
    };

    const nextItems = editingId
      ? config.items.map((item) => (item.id === editingId ? nextItem : item))
      : [nextItem, ...config.items];

    const nextEnabled = active ? true : config.enabled;

    const ok = await persistNotices(
      nextEnabled,
      nextItems,
      editingId
        ? 'Notice updated.'
        : !config.enabled && active
          ? 'Notice added and manual notices enabled.'
          : 'Notice added.'
    );
    if (ok) resetForm();
  }

  async function handleToggleMaster() {
    const nextEnabled = !config.enabled;
    await persistNotices(
      nextEnabled,
      config.items,
      nextEnabled ? 'Manual notices enabled for customers.' : 'Manual notices hidden from customers.'
    );
  }

  async function handleToggleItemActive(id: string) {
    const nextItems = config.items.map((item) =>
      item.id === id ? { ...item, active: !item.active, updatedAt: new Date().toISOString() } : item
    );
    const target = nextItems.find((i) => i.id === id);
    const nextEnabled = target?.active ? true : config.enabled;
    await persistNotices(
      nextEnabled,
      nextItems,
      target?.active ? 'Notice activated.' : 'Notice turned off.'
    );
  }

  async function handleDeleteItem(id: string) {
    const nextItems = config.items.filter((item) => item.id !== id);
    const ok = await persistNotices(config.enabled, nextItems, 'Notice deleted.');
    if (ok) {
      setConfirmDeleteId(null);
      if (editingId === id) resetForm();
    }
  }

  const activeCount = config.items.filter((i) => i.active).length;
  const pausedCount = config.items.filter((i) => i.active && i.level === 'PAUSED').length;

  return (
    <div className="space-y-5 overflow-x-hidden">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-4 border-b border-[#22242A]">
        <div>
          <h1 className="text-[20px] font-semibold tracking-tight text-[#F4F4F5]">
            Manual Notices
          </h1>
          <p className="text-[13px] text-[#8E929E] mt-1">
            100% manual store announcements shown on Login, Store, and Order modals. Never triggered automatically.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading || saving}
            onClick={loadData}
            className="h-9 px-3 text-[12px] font-medium text-[#A1A5B0] hover:text-[#F4F4F5] bg-[#131417] border border-[#22242A] rounded-[4px] inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            disabled={saving || config.items.length >= 30}
            onClick={openNewForm}
            className="h-9 px-3.5 text-[13px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px] inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Add Notice
          </button>
        </div>
      </div>

      {/* Master Display Toggle */}
      <div className="bg-[#131417] border border-[#22242A] rounded-[6px] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[14px] font-semibold text-[#F4F4F5]">
            Display Manual Notices to Customers
          </div>
          <p className="text-[12px] text-[#8E929E] mt-0.5">
            {config.enabled
              ? `${activeCount} active ${activeCount === 1 ? 'notice' : 'notices'} visible${
                  pausedCount > 0 ? ` (${pausedCount} pausing orders)` : ''
                }.`
              : 'All notices are currently hidden and no packs are paused by notice.'}
          </p>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={config.enabled}
          disabled={saving || loading}
          onClick={handleToggleMaster}
          className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
            config.enabled ? 'bg-[#16A34A]' : 'bg-[#2A2D35]'
          }`}
        >
          <span
            className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
              config.enabled ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {/* Add / Edit Form */}
      {formOpen && (
        <form
          onSubmit={handleSaveForm}
          className="bg-[#131417] border border-[#2563EB]/40 rounded-[6px] p-4 sm:p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[15px] font-semibold text-[#F4F4F5]">
              {editingId ? 'Edit Notice' : 'New Manual Notice'}
            </h2>
            <button
              type="button"
              onClick={resetForm}
              aria-label="Close notice form"
              className="w-8 h-8 rounded-[4px] flex items-center justify-center text-[#8E929E] hover:text-[#F4F4F5]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {(['INFO', 'DELAY', 'PAUSED'] as ManualNoticeLevel[]).map((lvl) => {
              const meta = LEVEL_META[lvl];
              const Icon = meta.icon;
              const selected = level === lvl;
              return (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setLevel(lvl)}
                  className={`p-3 rounded-[4px] border text-left transition-colors ${
                    selected
                      ? meta.bg
                      : 'border-[#22242A] bg-[#0B0C0E] hover:border-[#323640]'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Icon className={`w-4 h-4 shrink-0 ${meta.color}`} />
                    <span className={`text-[13px] font-semibold ${selected ? meta.color : 'text-[#F4F4F5]'}`}>
                      {meta.label}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#8E929E] mt-1 leading-snug">{meta.desc}</p>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-3">
            <div>
              <label className="block text-[12px] text-[#A1A5B0] mb-1">Title</label>
              <input
                type="text"
                required
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Temporary Delay on 60 UC"
                className="w-full h-10 px-3 text-[13px] bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <div>
              <label className="block text-[12px] text-[#A1A5B0] mb-1">Message</label>
              <textarea
                required
                rows={3}
                maxLength={500}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Write the exact message customers should see..."
                className="w-full px-3 py-2 text-[13px] bg-[#0B0C0E] border border-[#2A2D35] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB] resize-y"
              />
              <div className="text-[11px] text-[#71717A] text-right mt-0.5 font-mono">
                {message.length}/500
              </div>
            </div>
          </div>

          {/* Optional pack selector */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-[12px] text-[#A1A5B0]">
                Target Packs (optional — leave empty for Global)
              </label>
              {selectedPackIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedPackIds([])}
                  className="text-[11px] text-[#60A5FA] hover:underline"
                >
                  Clear ({selectedPackIds.length}) — make Global
                </button>
              )}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={packSearch}
                onChange={(e) => setPackSearch(e.target.value)}
                placeholder="Search packs to tag..."
                className="w-full h-9 pl-8 pr-3 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] placeholder:text-[#52525B] focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <div className="max-h-[180px] overflow-y-auto bg-[#0B0C0E] border border-[#22242A] rounded-[4px] divide-y divide-[#1C1E24]">
              {filteredPackages.length === 0 ? (
                <div className="p-3 text-[12px] text-[#71717A]">No packs found.</div>
              ) : (
                filteredPackages.map((pkg) => {
                  const checked = selectedPackIds.includes(pkg.id);
                  return (
                    <label
                      key={pkg.id}
                      className="flex items-center gap-2.5 px-3 py-2 text-[12px] cursor-pointer hover:bg-[#16181D]"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePackSelection(pkg.id)}
                        className="rounded border-[#3A3E4A] bg-[#0B0C0E] text-[#2563EB]"
                      />
                      <span className="text-[#F4F4F5] truncate flex-1">{pkg.name}</span>
                      <span className="text-[11px] text-[#71717A] shrink-0">{pkg.category}</span>
                    </label>
                  );
                })
              )}
            </div>
          </div>

          <label className="inline-flex items-center gap-2.5 text-[13px] text-[#D4D6DC] cursor-pointer">
            <input
              type="checkbox"
              checked={active}
              onChange={(e) => setActive(e.target.checked)}
              className="rounded border-[#3A3E4A] bg-[#0B0C0E]"
            />
            Active (show immediately when master toggle is ON)
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#22242A]">
            <button
              type="button"
              onClick={resetForm}
              className="h-9 px-3.5 text-[13px] text-[#A1A5B0] border border-[#2A2D35] rounded-[4px] hover:text-[#F4F4F5]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-9 px-4 text-[13px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[4px]"
            >
              {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Create Notice'}
            </button>
          </div>
        </form>
      )}

      {/* List of Notices */}
      {loading ? (
        <div className="py-12 text-center text-[13px] text-[#71717A] bg-[#131417] border border-[#22242A] rounded-[6px]">
          Loading manual notices...
        </div>
      ) : config.items.length === 0 ? (
        <div className="py-12 px-4 text-center bg-[#131417] border border-[#22242A] rounded-[6px] space-y-2">
          <Info className="w-6 h-6 text-[#52525B] mx-auto" />
          <div className="text-[14px] font-medium text-[#F4F4F5]">No manual notices yet</div>
          <p className="text-[12px] text-[#8E929E] max-w-[380px] mx-auto">
            Add a manual notice to inform customers about delays, maintenance, or pause ordering on specific packs.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {config.items.map((item) => {
            const meta = LEVEL_META[item.level];
            const Icon = meta.icon;
            const taggedNames =
              item.packIds && item.packIds.length > 0
                ? item.packIds.map((id) => packNameById.get(id) || id)
                : [];
            const isDeleting = confirmDeleteId === item.id;

            return (
              <div
                key={item.id}
                className={`bg-[#131417] border rounded-[6px] p-4 space-y-3 ${
                  item.active ? 'border-[#2A2D35]' : 'border-[#22242A] opacity-70'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Icon className={`w-4 h-4 shrink-0 ${meta.color}`} />
                      <span
                        className={`text-[11px] font-semibold uppercase tracking-wider ${meta.color}`}
                      >
                        {meta.label}
                      </span>
                      <span className="text-[14px] font-semibold text-[#F4F4F5] break-words">
                        {item.title}
                      </span>
                      {!item.active && (
                        <span className="text-[11px] text-[#71717A] font-medium">(Off)</span>
                      )}
                    </div>
                    <p className="text-[13px] text-[#A1A5B0] whitespace-pre-wrap break-words leading-relaxed">
                      {item.message}
                    </p>
                    <div className="text-[11px] text-[#71717A] pt-0.5 break-words">
                      Scope:{' '}
                      {taggedNames.length > 0 ? (
                        <span className="text-[#D4D6DC]">{taggedNames.join(', ')}</span>
                      ) : (
                        <span className="text-[#D4D6DC]">Global (all packs)</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={item.active}
                      aria-label={`Toggle notice ${item.title}`}
                      disabled={saving}
                      onClick={() => handleToggleItemActive(item.id)}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                        item.active ? 'bg-[#16A34A]' : 'bg-[#2A2D35]'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                          item.active ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>

                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => openEditForm(item)}
                      aria-label={`Edit ${item.title}`}
                      className="h-8 w-8 rounded-[4px] border border-[#22242A] bg-[#0B0C0E] flex items-center justify-center text-[#A1A5B0] hover:text-[#F4F4F5]"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>

                    {!isDeleting ? (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => setConfirmDeleteId(item.id)}
                        aria-label={`Delete ${item.title}`}
                        className="h-8 w-8 rounded-[4px] border border-[#22242A] bg-[#0B0C0E] flex items-center justify-center text-[#A1A5B0] hover:text-[#F87171]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleDeleteItem(item.id)}
                          className="h-8 px-2.5 text-[11px] font-medium bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded-[4px]"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="h-8 px-2 text-[11px] text-[#A1A5B0] border border-[#2A2D35] rounded-[4px]"
                        >
                          No
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
