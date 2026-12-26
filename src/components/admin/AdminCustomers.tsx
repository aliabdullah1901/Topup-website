import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { AlertTriangle, Copy, KeyRound, Plus, RefreshCw, Search, ShieldAlert, ShieldCheck, Wallet, X } from 'lucide-react';
import { apiFetch, ApiError, formatPkr, formatTimestamp } from '../../lib/api';
import type { CustomerRecord, CustomerType } from '../../types/portal';
import { StatusTag } from '../StatusTag';
import { WalletIntegrityModal } from './WalletIntegrityModal';

interface AdminCustomersProps {
  onNotify: (tone: 'success' | 'error', text: string) => void;
}

export function AdminCustomers({ onNotify }: AdminCustomersProps) {
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | CustomerType>('ALL');

  // Add Customer Modal
  const [showAdd, setShowAdd] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [contact, setContact] = useState('');
  const [initialPassword, setInitialPassword] = useState('');
  const [customerType, setCustomerType] = useState<CustomerType>('NON_REGULAR');
  const [creditLimitPkr, setCreditLimitPkr] = useState('50000');
  const [initialWalletPkr, setInitialWalletPkr] = useState('0');
  const [creating, setCreating] = useState(false);

  // One-time secret reveal modal
  const [credentialsModal, setCredentialsModal] = useState<{
    title: string;
    accessCode?: string;
  } | null>(null);

  // Edit / Reset Password Modal
  const [editModal, setEditModal] = useState<{
    customer: CustomerRecord;
    customerType: CustomerType;
    creditLimitPkr: string;
    newPassword: string;
    autoResetPassword: boolean;
  } | null>(null);

  // Edit / Add / Remove Balance Modal
  const [balanceModal, setBalanceModal] = useState<{
    customer: CustomerRecord;
    action: 'ADD' | 'REMOVE';
    amountPkr: string;
    reason: string;
  } | null>(null);

  // Scoped Wallet Integrity Diagnostic & Re-Seal Modal
  const [integrityCustomer, setIntegrityCustomer] = useState<CustomerRecord | null>(null);

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ customers: CustomerRecord[] }>('/api/v1/admin/customers');
      setCustomers(res.customers);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to load customers.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  async function handleIssueDeviceCode(c: CustomerRecord) {
    if (busyId === c.id) return;
    setBusyId(c.id);
    try {
      const res = await apiFetch<{ code: string; expiresAt: string }>(
        `/api/v1/admin/customers/${c.id}/device-code`,
        {
          method: 'POST',
          body: JSON.stringify({ expiresInHours: 24 }),
        }
      );
      setCredentialsModal({
        title: `One-Time Device Code for ${c.displayName} (expires in 24h)`,
        accessCode: res.code,
      });
      onNotify('success', `Issued one-time device code for ${c.displayName}.`);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to issue device code.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleResetDevices(c: CustomerRecord) {
    if (busyId === c.id) return;
    setBusyId(c.id);
    try {
      const res = await apiFetch<{ revokedCount: number }>(
        `/api/v1/admin/customers/${c.id}/reset-devices`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: 'Admin 1-click trusted device reset' }),
        }
      );
      onNotify(
        'success',
        `Revoked ${res.revokedCount} trusted device${res.revokedCount === 1 ? '' : 's'} for ${c.displayName}.`
      );
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to reset devices.');
    } finally {
      setBusyId(null);
    }
  }

  useEffect(() => {
    loadCustomers();
  }, [loadCustomers]);

  async function handleCreateCustomer(e: FormEvent) {
    e.preventDefault();
    const cleanPass = initialPassword.trim();
    if (cleanPass && cleanPass.length < 6) {
      onNotify('error', 'Initial password must be at least 6 characters (or leave blank to auto-generate).');
      return;
    }

    setCreating(true);
    try {
      const res = await apiFetch<{
        customer: CustomerRecord;
        oneTimeCredentials: { accessCode: string };
      }>('/api/v1/admin/customers', {
        method: 'POST',
        body: JSON.stringify({
          displayName: displayName.trim(),
          contact: contact.trim(),
          customerType,
          creditLimit: customerType === 'REGULAR' ? Math.round((Number(creditLimitPkr) || 0) * 100) : 0,
          walletBalance: customerType === 'NON_REGULAR' ? Math.round((Number(initialWalletPkr) || 0) * 100) : 0,
          initialPassword: cleanPass || undefined,
        }),
      });
      setShowAdd(false);
      setDisplayName('');
      setContact('');
      setInitialPassword('');
      setCredentialsModal({
        title: `Credentials for ${res.customer.displayName}`,
        accessCode: res.oneTimeCredentials.accessCode,
      });
      await loadCustomers();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to create customer.');
    } finally {
      setCreating(false);
    }
  }

  async function toggleStatus(c: CustomerRecord) {
    setBusyId(c.id);
    try {
      const res = await apiFetch<{ status: 'ACTIVE' | 'BLOCKED' }>(`/api/v1/admin/customers/${c.id}/toggle-status`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      onNotify('success', `${c.displayName} is now ${res.status}.`);
      await loadCustomers();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to toggle status.');
    } finally {
      setBusyId(null);
    }
  }

  async function settleLedger(c: CustomerRecord) {
    setBusyId(c.id);
    try {
      const res = await apiFetch<{ settledAmount: number }>(`/api/v1/admin/customers/${c.id}/settle-ledger`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      onNotify('success', `Settled ${formatPkr(res.settledAmount)} for ${c.displayName}.`);
      await loadCustomers();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to settle ledger.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleAdjustBalance(e: FormEvent) {
    e.preventDefault();
    if (!balanceModal) return;
    const amountMinor = Math.round((Number(balanceModal.amountPkr) || 0) * 100);
    if (!Number.isFinite(amountMinor) || amountMinor <= 0) {
      onNotify('error', 'Enter a valid amount greater than 0.');
      return;
    }
    const cleanReason = balanceModal.reason.trim();
    if (cleanReason.length < 2) {
      onNotify('error', 'Please enter a short reason for this balance change.');
      return;
    }

    setBusyId(balanceModal.customer.id);
    try {
      await apiFetch(`/api/v1/admin/customers/${balanceModal.customer.id}/adjust-balance`, {
        method: 'POST',
        body: JSON.stringify({
          action: balanceModal.action,
          amount: amountMinor,
          reason: cleanReason,
        }),
      });
      onNotify(
        'success',
        `${balanceModal.action === 'ADD' ? 'Added' : 'Removed'} ${formatPkr(amountMinor)} ${
          balanceModal.action === 'ADD' ? 'for' : 'from'
        } ${balanceModal.customer.displayName}.`
      );
      setBalanceModal(null);
      await loadCustomers();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to update balance.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveEdit(e: FormEvent) {
    e.preventDefault();
    if (!editModal) return;
    const customPass = editModal.newPassword.trim();
    if (customPass && customPass.length < 6) {
      onNotify('error', 'New password must be at least 6 characters.');
      return;
    }

    setBusyId(editModal.customer.id);
    try {
      const res = await apiFetch<{ newAccessCode: string | null }>(`/api/v1/admin/customers/${editModal.customer.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          customerType: editModal.customerType,
          creditLimit: Math.round((Number(editModal.creditLimitPkr) || 0) * 100),
          newPassword: customPass || undefined,
          resetAccessCode: !customPass && editModal.autoResetPassword,
        }),
      });
      const targetName = editModal.customer.displayName;
      setEditModal(null);
      if (res.newAccessCode) {
        setCredentialsModal({
          title: `Updated Password for ${targetName}`,
          accessCode: res.newAccessCode,
        });
      } else {
        onNotify('success', `Updated ${targetName}.`);
      }
      await loadCustomers();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to update customer.');
    } finally {
      setBusyId(null);
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      onNotify('success', 'Copied to clipboard.');
    } catch {
      onNotify('error', 'Clipboard copy unavailable.');
    }
  }

  const mismatchedCount = useMemo(
    () => customers.filter((c) => c.integrity && !c.integrity.isHealthy).length,
    [customers]
  );

  const filteredCustomers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return customers.filter((c) => {
      if (typeFilter !== 'ALL' && c.customerType !== typeFilter) return false;
      if (q) {
        return (
          c.displayName.toLowerCase().includes(q) ||
          c.contact.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [customers, searchQuery, typeFilter]);

  return (
    <section className="bg-[#131417] border border-[#22242A] rounded-[6px] overflow-hidden">
      <div className="p-4 border-b border-[#22242A] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-[#F4F4F5]">Customers & Access</h2>
          <p className="text-[12px] text-[#8E929E] mt-0.5">
            Create accounts, set initial passwords, and manage PKR balances. New devices are activated using codes in the Devices tab.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => loadCustomers()}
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
            Add Customer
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
            placeholder="Search customer name or phone/email..."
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
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as 'ALL' | CustomerType)}
          className="h-8 px-2.5 text-[12px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
        >
          <option value="ALL">All Types</option>
          <option value="NON_REGULAR">Non-Regular (Wallet)</option>
          <option value="REGULAR">Regular (Credit)</option>
        </select>
      </div>

      {mismatchedCount > 0 && (
        <div className="px-4 py-2.5 border-b border-[#EF4444]/30 bg-[#EF4444]/10 flex items-center gap-2 text-[12px] text-[#FCA5A5]">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            {mismatchedCount} {mismatchedCount === 1 ? 'account has' : 'accounts have'} a wallet integrity mismatch. Click <span className="font-semibold text-[#F4F4F5]">Re-Seal</span> on the affected row to inspect Live Unpaid, Signed Snapshot, Gap, and Wallet Drift.
          </span>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[#22242A] text-[11px] font-medium text-[#8E929E]">
              <th className="py-2.5 px-4">Customer</th>
              <th className="py-2.5 px-3">Type</th>
              <th className="py-2.5 px-3">Status</th>
              <th className="py-2.5 px-3 text-right">Balance / Ledger (PKR)</th>
              <th className="py-2.5 px-3">Created</th>
              <th className="py-2.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#22242A] text-[13px]">
            {loading ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-[#8E929E]">
                  Loading customers...
                </td>
              </tr>
            ) : filteredCustomers.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-[#8E929E]">
                  {customers.length === 0 ? 'No customers added yet.' : 'No customers match your search.'}
                </td>
              </tr>
            ) : (
              filteredCustomers.map((c) => (
                <tr key={c.id} className="hover:bg-[#1A1C21]">
                  <td className="py-2.5 px-4">
                    <div className="font-medium text-[#F4F4F5]">{c.displayName}</div>
                    <div className="text-[11px] font-mono text-[#8E929E]">{c.contact}</div>
                  </td>
                  <td className="py-2.5 px-3">
                    <StatusTag label={c.customerType === 'REGULAR' ? 'Regular' : 'Prepaid'} tone="neutral" />
                  </td>
                  <td className="py-2.5 px-3">
                    <button
                      type="button"
                      disabled={busyId === c.id}
                      onClick={() => toggleStatus(c)}
                      className={`h-7 px-2.5 text-[11px] font-medium rounded-[4px] border transition-colors ${
                        c.status === 'ACTIVE'
                          ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[#4ADE80] hover:bg-[#22C55E]/20'
                          : 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#F87171] hover:bg-[#EF4444]/20'
                      }`}
                    >
                      {c.status === 'ACTIVE' ? 'Active' : 'Blocked'}
                    </button>
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[12px]">
                    {c.customerType === 'REGULAR' ? (
                      <div>
                        <span className="text-[#F4F4F5]">Unpaid: {formatPkr(c.unpaidLedgerBalance)}</span>
                        <span className="text-[#8E929E]"> / {formatPkr(c.creditLimit)}</span>
                      </div>
                    ) : (
                      <span className="text-[#F4F4F5]">Wallet: {formatPkr(c.walletBalance)}</span>
                    )}
                    {c.integrity && !c.integrity.isHealthy && (
                      <div className="text-[11px] text-[#F87171] mt-0.5">
                        {c.integrity.reason === 'MISSING_SNAPSHOT'
                          ? 'Snapshot missing'
                          : c.integrity.unpaidGapMinor !== null && c.integrity.unpaidGapMinor !== 0
                          ? `Snap: ${formatPkr(c.integrity.snapshotUnpaidMinor ?? 0)} · Gap ${
                              c.integrity.unpaidGapMinor > 0 ? '+' : '-'
                            }${formatPkr(Math.abs(c.integrity.unpaidGapMinor))}`
                          : c.integrity.walletDriftMinor !== null && c.integrity.walletDriftMinor !== 0
                          ? `Wallet drift ${c.integrity.walletDriftMinor > 0 ? '+' : '-'}${formatPkr(
                              Math.abs(c.integrity.walletDriftMinor)
                            )}`
                          : c.integrity.reason}
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 px-3 font-mono text-[11px] text-[#8E929E] tabular-nums whitespace-nowrap">
                    {formatTimestamp(c.createdAt)}
                  </td>
                  <td className="py-2.5 px-4 text-right">
                    <div className="inline-flex flex-wrap justify-end items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setEditModal({
                            customer: c,
                            customerType: c.customerType,
                            creditLimitPkr: (c.creditLimit / 100).toFixed(c.creditLimit % 100 === 0 ? 0 : 2),
                            newPassword: '',
                            autoResetPassword: false,
                          })
                        }
                        className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#2563EB]/40 text-[#93C5FD] hover:bg-[#2563EB]/10 inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <KeyRound className="w-3 h-3" />
                        Reset / Edit
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setBalanceModal({
                            customer: c,
                            action: 'ADD',
                            amountPkr: '',
                            reason: '',
                          })
                        }
                        className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#F59E0B]/40 text-[#FBBF24] hover:bg-[#F59E0B]/10 inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <Wallet className="w-3 h-3" />
                        Balance
                      </button>
                      <button
                        type="button"
                        onClick={() => setIntegrityCustomer(c)}
                        className={`px-2 py-1 text-[11px] font-medium rounded-[4px] border inline-flex items-center gap-1 whitespace-nowrap ${
                          c.integrity && !c.integrity.isHealthy
                            ? 'border-[#EF4444]/60 bg-[#EF4444]/15 text-[#FCA5A5] hover:bg-[#EF4444]/25'
                            : 'border-[#22242A] text-[#A1A5B0] hover:text-[#F4F4F5] hover:bg-[#1A1C21]'
                        }`}
                      >
                        {c.integrity && !c.integrity.isHealthy ? (
                          <ShieldAlert className="w-3 h-3" />
                        ) : (
                          <ShieldCheck className="w-3 h-3" />
                        )}
                        {c.integrity && !c.integrity.isHealthy ? 'Re-Seal' : 'Integrity'}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === c.id}
                        onClick={() => handleIssueDeviceCode(c)}
                        className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#38BDF8]/40 text-[#7DD3FC] hover:bg-[#38BDF8]/10 whitespace-nowrap disabled:opacity-40"
                        title="Issue a 24h single-use device registration code"
                      >
                        Device Code
                      </button>
                      <button
                        type="button"
                        disabled={busyId === c.id}
                        onClick={() => handleResetDevices(c)}
                        className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#EF4444]/35 text-[#FCA5A5] hover:bg-[#EF4444]/10 whitespace-nowrap disabled:opacity-40"
                        title="Revoke all trusted devices for this account"
                      >
                        Reset Devices
                      </button>
                      {c.customerType === 'REGULAR' && c.unpaidLedgerBalance > 0 && (
                        <button
                          type="button"
                          disabled={busyId === c.id}
                          onClick={() => settleLedger(c)}
                          className="px-2 py-1 text-[11px] font-medium rounded-[4px] border border-[#22C55E]/40 text-[#4ADE80] hover:bg-[#22C55E]/10 whitespace-nowrap"
                        >
                          Settle Bill
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Add Customer Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-[440px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-[14px] font-semibold text-[#F4F4F5]">Add Customer</h3>
              <button type="button" onClick={() => setShowAdd(false)} className="text-[#8E929E] hover:text-[#F4F4F5]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateCustomer} className="space-y-3">
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Display Name</label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Customer full name"
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Phone or Email</label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  placeholder="03xx-xxxxxxx or email@example.com"
                  className="w-full h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">
                  Initial Password (optional — leave blank to auto-generate)
                </label>
                <input
                  type="text"
                  value={initialPassword}
                  onChange={(e) => setInitialPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  className="w-full h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Account Type</label>
                <select
                  value={customerType}
                  onChange={(e) => setCustomerType(e.target.value as CustomerType)}
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                >
                  <option value="NON_REGULAR">Non-Regular (Wallet / Deposit)</option>
                  <option value="REGULAR">Regular (Credit Ledger)</option>
                </select>
              </div>

              {customerType === 'REGULAR' ? (
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Credit Limit (PKR)</label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={creditLimitPkr}
                    onChange={(e) => setCreditLimitPkr(e.target.value)}
                    className="w-full h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Initial Wallet Balance (PKR)</label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={initialWalletPkr}
                    onChange={(e) => setInitialWalletPkr(e.target.value)}
                    className="w-full h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
              )}

              <p className="text-[11px] text-[#8E929E] pt-1">
                First-time sign in on a new device uses a code from the <span className="text-[#D4D6DC]">Devices</span> tab.
              </p>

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
                  disabled={creating}
                  className="h-8 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px]"
                >
                  {creating ? 'Creating...' : 'Create Customer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit / Reset Password Modal */}
      {editModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-[420px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5">
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-[14px] font-semibold text-[#F4F4F5]">Edit / Reset Password</h3>
              <button type="button" onClick={() => setEditModal(null)} className="text-[#8E929E] hover:text-[#F4F4F5]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[12px] text-[#8E929E] mb-4">{editModal.customer.displayName} · {editModal.customer.contact}</p>
            <form onSubmit={handleSaveEdit} className="space-y-3">
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Account Type</label>
                <select
                  value={editModal.customerType}
                  onChange={(e) =>
                    setEditModal({ ...editModal, customerType: e.target.value as CustomerType })
                  }
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                >
                  <option value="NON_REGULAR">Non-Regular (Wallet)</option>
                  <option value="REGULAR">Regular (Credit)</option>
                </select>
              </div>
              {editModal.customerType === 'REGULAR' && (
                <div>
                  <label className="block text-[12px] text-[#A1A5B0] mb-1">Credit Limit (PKR)</label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={editModal.creditLimitPkr}
                    onChange={(e) => setEditModal({ ...editModal, creditLimitPkr: e.target.value })}
                    className="w-full h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                  />
                </div>
              )}

              <div className="pt-2 border-t border-[#22242A] space-y-2.5">
                <label className="block text-[12px] font-medium text-[#F4F4F5]">
                  Reset Customer Password (optional)
                </label>
                <input
                  type="text"
                  value={editModal.newPassword}
                  onChange={(e) =>
                    setEditModal({ ...editModal, newPassword: e.target.value, autoResetPassword: false })
                  }
                  placeholder="Enter new custom password (min 6 chars)"
                  className="w-full h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
                {!editModal.newPassword.trim() && (
                  <label className="flex items-center gap-2 text-[12px] text-[#A1A5B0] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editModal.autoResetPassword}
                      onChange={(e) => setEditModal({ ...editModal, autoResetPassword: e.target.checked })}
                    />
                    Auto-generate a random password instead
                  </label>
                )}
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditModal(null)}
                  className="h-8 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyId === editModal.customer.id}
                  className="h-8 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px]"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Adjust Balance Modal */}
      {balanceModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-[420px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5">
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-[14px] font-semibold text-[#F4F4F5]">Edit / Adjust Balance</h3>
              <button
                type="button"
                onClick={() => setBalanceModal(null)}
                className="text-[#8E929E] hover:text-[#F4F4F5]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[12px] text-[#8E929E] mb-4">
              {balanceModal.customer.displayName} · Current{' '}
              {balanceModal.customer.customerType === 'REGULAR'
                ? `Unpaid: ${formatPkr(balanceModal.customer.unpaidLedgerBalance)}`
                : `Wallet: ${formatPkr(balanceModal.customer.walletBalance)}`}
            </p>
            <form onSubmit={handleAdjustBalance} className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setBalanceModal({ ...balanceModal, action: 'ADD' })}
                  className={`h-9 rounded-[4px] text-[12px] font-medium border ${
                    balanceModal.action === 'ADD'
                      ? 'border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]'
                      : 'border-[#22242A] bg-[#0B0C0E] text-[#8E929E]'
                  }`}
                >
                  Add {balanceModal.customer.customerType === 'REGULAR' ? 'to Unpaid' : 'Balance'}
                </button>
                <button
                  type="button"
                  onClick={() => setBalanceModal({ ...balanceModal, action: 'REMOVE' })}
                  className={`h-9 rounded-[4px] text-[12px] font-medium border ${
                    balanceModal.action === 'REMOVE'
                      ? 'border-[#EF4444] bg-[#EF4444]/15 text-[#F87171]'
                      : 'border-[#22242A] bg-[#0B0C0E] text-[#8E929E]'
                  }`}
                >
                  Remove {balanceModal.customer.customerType === 'REGULAR' ? 'from Unpaid' : 'Balance'}
                </button>
              </div>
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Amount (PKR)</label>
                <input
                  type="number"
                  required
                  min="1"
                  step="0.01"
                  value={balanceModal.amountPkr}
                  onChange={(e) => setBalanceModal({ ...balanceModal, amountPkr: e.target.value })}
                  placeholder="Enter amount in PKR"
                  className="w-full h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#A1A5B0] mb-1">Reason (logged in ledger & audit)</label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={200}
                  value={balanceModal.reason}
                  onChange={(e) => setBalanceModal({ ...balanceModal, reason: e.target.value })}
                  placeholder="e.g. Manual payment correction or refund adjustment"
                  className="w-full h-9 px-3 text-[13px] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#F4F4F5]"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setBalanceModal(null)}
                  className="h-8 px-3 text-[12px] text-[#A1A5B0] border border-[#22242A] rounded-[4px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyId === balanceModal.customer.id}
                  className={`h-8 px-4 text-[12px] font-medium text-white rounded-[4px] ${
                    balanceModal.action === 'ADD'
                      ? 'bg-[#16A34A] hover:bg-[#15803D]'
                      : 'bg-[#DC2626] hover:bg-[#B91C1C]'
                  }`}
                >
                  {balanceModal.action === 'ADD' ? 'Add Balance' : 'Remove Balance'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* One-Time Credentials Modal */}
      {credentialsModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-[460px] bg-[#131417] border border-[#22242A] rounded-[6px] p-5">
            <h3 className="text-[14px] font-semibold text-[#F4F4F5] mb-1">{credentialsModal.title}</h3>
            <p className="text-[12px] text-[#8E929E] mb-4">
              Share this password with your customer now. Passwords are hashed and cannot be viewed again. For their first login on a new device, share a code from the <span className="text-[#D4D6DC]">Devices</span> tab.
            </p>
            <div className="space-y-3">
              {credentialsModal.accessCode && (
                <div>
                  <label className="block text-[11px] text-[#8E929E] mb-1">Password</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={credentialsModal.accessCode}
                      className="flex-1 h-9 px-3 text-[13px] font-mono bg-[#0B0C0E] border border-[#22242A] rounded-[4px] text-[#4ADE80]"
                    />
                    <button
                      type="button"
                      onClick={() => copyText(credentialsModal.accessCode!)}
                      className="h-9 px-3 border border-[#22242A] rounded-[4px] text-[#A1A5B0] hover:text-[#F4F4F5]"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setCredentialsModal(null)}
                className="h-8 px-4 text-[12px] font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[4px]"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Scoped Wallet Integrity Diagnostic & Re-Seal Modal */}
      {integrityCustomer && (
        <WalletIntegrityModal
          customer={integrityCustomer}
          onClose={() => setIntegrityCustomer(null)}
          onNotify={onNotify}
          onResealed={async () => {
            await loadCustomers();
          }}
        />
      )}
    </section>
  );
}
