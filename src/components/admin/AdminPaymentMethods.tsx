import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { ImagePlus, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { apiFetch, ApiError } from '../../lib/api';
import type { PaymentMethodRecord } from '../../types/portal';
import { StatusTag } from '../StatusTag';

interface AdminPaymentMethodsProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

export function AdminPaymentMethods({ onNotify }: AdminPaymentMethodsProps) {
  const [methods, setMethods] = useState<PaymentMethodRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<PaymentMethodRecord | null>(null);
  const [name, setName] = useState('');
  const [accountTitle, setAccountTitle] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [instructions, setInstructions] = useState('');
  const [qrImageUrl, setQrImageUrl] = useState('');
  const [sortOrder, setSortOrder] = useState('10');
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadMethods = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ paymentMethods: PaymentMethodRecord[] }>('/api/v1/admin/payment-methods');
      setMethods(res.paymentMethods);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to load payment details.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadMethods();
  }, [loadMethods]);

  function openCreate() {
    setEditing(null);
    setName('');
    setAccountTitle('');
    setAccountNumber('');
    setInstructions('');
    setQrImageUrl('');
    setSortOrder(String((methods.length + 1) * 10));
    setIsActive(true);
    setModalOpen(true);
  }

  function openEdit(m: PaymentMethodRecord) {
    setEditing(m);
    setName(m.name);
    setAccountTitle(m.accountTitle);
    setAccountNumber(m.accountNumber);
    setInstructions(m.instructions || '');
    setQrImageUrl(m.qrImageUrl || '');
    setSortOrder(String(m.sortOrder));
    setIsActive(m.isActive);
    setModalOpen(true);
  }

  function handleQrFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      onNotify('error', 'Upload a PNG, JPG, WebP, or GIF QR image.');
      return;
    }
    if (file.size > 1_500_000) {
      onNotify('error', 'QR image must be smaller than 1.5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result !== 'string') return;
      const dataUrl = reader.result;
      try {
        const res = await apiFetch<{ url: string }>('/api/v1/admin/upload-image', {
          method: 'POST',
          body: JSON.stringify({ dataUrl, fileName: 'payment-qr', folder: '/topupstore/qr' }),
        });
        setQrImageUrl(res.url);
      } catch {
        setQrImageUrl(dataUrl);
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    const orderNum = Number(sortOrder);
    if (!Number.isInteger(orderNum) || orderNum < 0) {
      onNotify('error', 'Sort order must be 0 or higher.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        accountTitle: accountTitle.trim(),
        accountNumber: accountNumber.trim(),
        instructions: instructions.trim(),
        qrImageUrl: qrImageUrl.trim(),
        sortOrder: orderNum,
        isActive,
      };
      if (editing) {
        await apiFetch(`/api/v1/admin/payment-methods/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        onNotify('success', `Updated "${name.trim()}".`);
      } else {
        await apiFetch('/api/v1/admin/payment-methods', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onNotify('success', `Added payment option "${name.trim()}".`);
      }
      setModalOpen(false);
      await loadMethods();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to save payment details.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(m: PaymentMethodRecord) {
    setBusyId(m.id);
    try {
      await apiFetch(`/api/v1/admin/payment-methods/${m.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !m.isActive }),
      });
      onNotify('success', `${m.name} ${!m.isActive ? 'shown to customers' : 'hidden'}.`);
      await loadMethods();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to update status.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(m: PaymentMethodRecord) {
    setBusyId(m.id);
    try {
      await apiFetch(`/api/v1/admin/payment-methods/${m.id}`, { method: 'DELETE' });
      onNotify('success', `Removed "${m.name}".`);
      await loadMethods();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to remove payment method.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
      <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-[#F4F4F5]">Payment Details</h2>
          <p className="text-[12px] text-[#8E929E] mt-0.5">
            Accounts and QR codes shown to customers during deposits, payment clear, and manual orders.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => loadMethods()}
            className="h-8 px-2.5 text-[12px] text-[#A1A5B0] hover:text-[#F4F4F5] border border-[#22242A] rounded-[4px] flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="h-8 px-3 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] flex items-center gap-1.5 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Payment Option
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[#22242A] text-[11px] font-medium text-[#8E929E]">
              <th className="py-2.5 px-4">Order</th>
              <th className="py-2.5 px-3">Method</th>
              <th className="py-2.5 px-3">Account Title</th>
              <th className="py-2.5 px-3">Account / Wallet Number</th>
              <th className="py-2.5 px-3">QR</th>
              <th className="py-2.5 px-3">Status</th>
              <th className="py-2.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#22242A] text-[13px]">
            {loading ? (
              <tr>
                <td colSpan={7} className="py-10 text-center text-[#8E929E]">
                  Loading payment details...
                </td>
              </tr>
            ) : methods.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-10 text-center text-[#8E929E]">
                  No payment options added yet. Add JazzCash, Easypaisa, Bank Transfer, or USDT for customers.
                </td>
              </tr>
            ) : (
              methods.map((m) => (
                <tr key={m.id} className="hover:bg-[#1A1C21]">
                  <td className="py-2.5 px-4 font-mono text-[12px] tabular-nums text-[#8E929E]">{m.sortOrder}</td>
                  <td className="py-2.5 px-3">
                    <div className="font-medium text-[#F4F4F5]">{m.name}</div>
                    {m.instructions && (
                      <div className="text-[11px] text-[#8E929E] max-w-[260px] truncate">{m.instructions}</div>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-[#D4D6DC]">{m.accountTitle}</td>
                  <td className="py-2.5 px-3 font-mono text-[12px] text-[#F4F4F5]">{m.accountNumber}</td>
                  <td className="py-2.5 px-3">
                    {m.qrImageUrl ? (
                      <img
                        src={m.qrImageUrl}
                        alt={`${m.name} QR`}
                        className="w-9 h-9 object-contain bg-white rounded-[3px] border border-[#22242A]"
                      />
                    ) : (
                      <span className="text-[11px] text-[#5E626E]">None</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3">
                    <button
                      type="button"
                      disabled={busyId === m.id}
                      onClick={() => handleToggle(m)}
                      className="text-left"
                    >
                      <StatusTag label={m.isActive ? 'Active' : 'Hidden'} tone={m.isActive ? 'success' : 'neutral'} />
                    </button>
                  </td>
                  <td className="py-2.5 px-4 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEdit(m)}
                        className="h-7 px-2 text-[11px] border border-[#22242A] text-[#A1A5B0] hover:text-[#F4F4F5] rounded-[4px] inline-flex items-center gap-1"
                      >
                        <Pencil className="w-3 h-3" />
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busyId === m.id}
                        onClick={() => handleDelete(m)}
                        className="h-7 px-2 text-[11px] border border-[#EF4444]/35 text-[#F87171] hover:bg-[#EF4444]/10 rounded-[4px] inline-flex items-center gap-1"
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
          <div className="w-full max-w-[460px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-[14px] font-semibold text-[#F4F4F5]">
                {editing ? `Edit ${editing.name}` : 'Add Payment Option'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="text-[#8E929E] hover:text-[#F4F4F5]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-3">
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Method Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. JazzCash, Easypaisa, Bank Transfer, USDT (TRC20)"
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Account Title</label>
                  <input
                    type="text"
                    required
                    value={accountTitle}
                    onChange={(e) => setAccountTitle(e.target.value)}
                    placeholder="Account holder name"
                    className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Account / Wallet Number</label>
                  <input
                    type="text"
                    required
                    value={accountNumber}
                    onChange={(e) => setAccountNumber(e.target.value)}
                    placeholder="03xx-xxxxxxx or address"
                    className="w-full h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Instructions (Optional)</label>
                <textarea
                  rows={2}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="Short note for customers, e.g. send exact amount and paste TID"
                  className="w-full p-2.5 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[12px] text-[#A1A5B0]">QR Code Image URL or Upload (Optional)</label>
                  <label className="text-[11px] text-[#60A5FA] hover:text-[#93C5FD] cursor-pointer inline-flex items-center gap-1">
                    <ImagePlus className="w-3.5 h-3.5" />
                    Upload
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      onChange={handleQrFile}
                      className="hidden"
                    />
                  </label>
                </div>
                <input
                  type="text"
                  value={qrImageUrl}
                  onChange={(e) => setQrImageUrl(e.target.value)}
                  placeholder="https://i.ibb.co/... or upload PNG/JPG"
                  className="w-full h-9 px-3 text-[12px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5] focus:outline-none focus:border-[#2563EB]"
                />
                {qrImageUrl && (
                  <div className="mt-2 p-2 bg-[#0B0C0E] border border-[#22242A] rounded-[4px] flex items-center justify-between gap-3">
                    <img
                      src={qrImageUrl}
                      alt="QR preview"
                      className="w-16 h-16 object-contain bg-white rounded-[3px]"
                    />
                    <button
                      type="button"
                      onClick={() => setQrImageUrl('')}
                      className="text-[11px] text-[#F87171] hover:underline"
                    >
                      Remove QR
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Display Order</label>
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    value={sortOrder}
                    onChange={(e) => setSortOrder(e.target.value)}
                    className="w-full h-9 px-3 text-[13px] font-mono tabular-nums bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Visibility</label>
                  <button
                    type="button"
                    onClick={() => setIsActive(!isActive)}
                    className={`w-full h-9 px-3 text-[13px] rounded-[4px] border text-left ${
                      isActive
                        ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[#4ADE80]'
                        : 'border-[#22242A] bg-[#0B0C0E] text-[#8E929E]'
                    }`}
                  >
                    {isActive ? 'Active (Shown)' : 'Hidden'}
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
                  className="h-8 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px] disabled:opacity-50"
                >
                  {saving ? 'Saving...' : editing ? 'Save Changes' : 'Add Option'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
