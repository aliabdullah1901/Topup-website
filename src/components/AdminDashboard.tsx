import { useCallback, useEffect, useState } from 'react';
import {
  CheckSquare,
  CreditCard,
  FileText,
  FolderTree,
  GitCompare,
  Layers,
  LogOut,
  SlidersHorizontal,
  Smartphone,
  Users,
  Wallet,
} from 'lucide-react';
import { apiFetch, ApiError } from '../lib/api';
import type {
  AdminOrder,
  AdminSessionUser,
  PendingTopup,
  ProviderBalances,
} from '../types/portal';
import { AdminAuditLogs } from './admin/AdminAuditLogs';
import { AdminCatalogSync } from './admin/AdminCatalogSync';
import { AdminCategories } from './admin/AdminCategories';
import { AdminCustomers } from './admin/AdminCustomers';
import { AdminDevices } from './admin/AdminDevices';
import { AdminOrdersQueue } from './admin/AdminOrdersQueue';
import { AdminPackages } from './admin/AdminPackages';
import { AdminPaymentMethods } from './admin/AdminPaymentMethods';
import { AdminProviders } from './admin/AdminProviders';
import { AdminVerifications } from './admin/AdminVerifications';

interface AdminDashboardProps {
  user: AdminSessionUser;
  onLogout: () => void;
}

type AdminSection =
  | 'verifications'
  | 'queues'
  | 'sync'
  | 'packages'
  | 'categories'
  | 'customers'
  | 'devices'
  | 'payments'
  | 'providers'
  | 'audit';

const NAV_ITEMS: Array<{ key: AdminSection; label: string; icon: typeof CheckSquare }> = [
  { key: 'verifications', label: 'Approvals', icon: CheckSquare },
  { key: 'queues', label: 'Orders & Chat', icon: Layers },
  { key: 'sync', label: 'All Items', icon: GitCompare },
  { key: 'packages', label: 'Products & Prices', icon: SlidersHorizontal },
  { key: 'categories', label: 'Categories', icon: FolderTree },
  { key: 'customers', label: 'Customers', icon: Users },
  { key: 'devices', label: 'Devices', icon: Smartphone },
  { key: 'payments', label: 'Payment Details', icon: CreditCard },
  { key: 'providers', label: 'Balances', icon: Wallet },
  { key: 'audit', label: 'Audit Logs', icon: FileText },
];

export function AdminDashboard({ user, onLogout }: AdminDashboardProps) {
  const [section, setSection] = useState<AdminSection>('verifications');
  const [pendingOrders, setPendingOrders] = useState<AdminOrder[]>([]);
  const [pendingTopups, setPendingTopups] = useState<PendingTopup[]>([]);
  const [loadingPending, setLoadingPending] = useState(true);
  const [providers, setProviders] = useState<ProviderBalances | null>(null);
  const [loadingProviders, setLoadingProviders] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const notify = useCallback((tone: 'success' | 'error', text: string) => {
    setNotice({ tone, text });
  }, []);

  const loadPending = useCallback(async () => {
    setLoadingPending(true);
    try {
      const res = await apiFetch<{ pendingOrders: AdminOrder[]; pendingTopups: PendingTopup[] }>(
        '/api/v1/admin/verifications/pending'
      );
      setPendingOrders(res.pendingOrders);
      setPendingTopups(res.pendingTopups);
    } catch (err) {
      if (err instanceof ApiError && err.status !== 401 && err.status !== 403) {
        notify('error', err.message);
      }
    } finally {
      setLoadingPending(false);
    }
  }, [notify]);

  const loadProviders = useCallback(async () => {
    setLoadingProviders(true);
    try {
      const res = await apiFetch<ProviderBalances>('/api/v1/admin/providers/status');
      setProviders(res);
    } catch (err) {
      if (err instanceof ApiError && err.status !== 401 && err.status !== 403) {
        notify('error', err.message);
      }
    } finally {
      setLoadingProviders(false);
    }
  }, [notify]);

  useEffect(() => {
    loadPending();
    loadProviders();
  }, [loadPending, loadProviders]);

  const pendingTotal = pendingOrders.length + pendingTopups.length;
  const activeNav = NAV_ITEMS.find((n) => n.key === section)!;
  const anyLowBalance = Boolean(
    providers?.ragner.lowBalance || providers?.th.lowBalance || providers?.gorib.lowBalance
  );

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#F4F4F5] flex flex-col lg:flex-row">
      <aside className="hidden lg:flex lg:w-[236px] lg:shrink-0 flex-col bg-[#131417] border-r border-[#22242A]">
        <div className="h-14 px-5 border-b border-[#22242A] flex items-center justify-between">
          <span className="text-[15px] font-semibold tracking-tight text-[#F4F4F5]">Candy E Store</span>
          <span className="text-[11px] font-mono text-[#8E929E]">{user.username}</span>
        </div>

        <nav className="flex-1 p-2.5 space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setSection(item.key)}
                className={`w-full h-9 px-3 rounded-[4px] text-[13px] font-medium flex items-center justify-between transition-colors ${
                  active
                    ? 'bg-[#2563EB]/15 text-[#93C5FD]'
                    : 'text-[#A1A5B0] hover:text-[#F4F4F5] hover:bg-[#1A1C21]'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.key === 'verifications' && pendingTotal > 0 && (
                  <span className="font-mono text-[11px] tabular-nums text-[#FBBF24] ml-2">
                    {pendingTotal}
                  </span>
                )}
                {item.key === 'providers' && anyLowBalance && (
                  <span className="font-mono text-[10px] text-[#FBBF24] ml-2">LOW</span>
                )}
              </button>
            );
          })}
        </nav>

        <button
          type="button"
          onClick={() => setSection('providers')}
          className="p-4 border-t border-[#22242A] text-[12px] text-[#8E929E] hover:bg-[#1A1C21] transition-colors space-y-1.5 text-left"
        >
          <div className="flex items-center justify-between">
            <span>Ragner</span>
            <span
              className={`font-mono tabular-nums ${
                providers?.ragner.lowBalance ? 'text-[#FBBF24]' : 'text-[#D4D6DC]'
              }`}
            >
              {providers?.ragner.configured
                ? providers.ragner.balance !== null
                  ? `$${Number(providers.ragner.balance).toFixed(2)}`
                  : 'Error'
                : 'Unset'}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>TH Gamers</span>
            <span
              className={`font-mono tabular-nums ${
                providers?.th.lowBalance ? 'text-[#FBBF24]' : 'text-[#D4D6DC]'
              }`}
            >
              {providers?.th.configured
                ? providers.th.balanceUsd !== null
                  ? `$${providers.th.balanceUsd.toFixed(2)}`
                  : 'Error'
                : 'Unset'}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>GORIB</span>
            <span
              className={`font-mono tabular-nums ${
                providers?.gorib.lowBalance ? 'text-[#FBBF24]' : 'text-[#D4D6DC]'
              }`}
            >
              {providers?.gorib.configured
                ? providers.gorib.balanceUsd !== null
                  ? `$${providers.gorib.balanceUsd.toFixed(2)}`
                  : 'Error'
                : 'Unset'}
            </span>
          </div>
        </button>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 border-b border-[#22242A] bg-[#131417] px-4 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-[13px] min-w-0">
            <span className="text-[#8E929E] whitespace-nowrap">Admin</span>
            <span className="text-[#3E424C]">/</span>
            <span className="font-medium text-[#F4F4F5] truncate">{activeNav.label}</span>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="h-8 px-3 text-[12px] font-medium text-[#A1A5B0] hover:text-[#F4F4F5] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            Logout
          </button>
        </header>

        <div className="lg:hidden border-b border-[#22242A] bg-[#131417] px-4 py-2 flex items-center gap-1.5 overflow-x-auto">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setSection(item.key)}
              className={`px-3 py-1.5 text-[12px] font-medium rounded-[4px] whitespace-nowrap shrink-0 ${
                section === item.key
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#A1A5B0] hover:text-[#F4F4F5]'
              }`}
            >
              {item.label}
              {item.key === 'verifications' && pendingTotal > 0 ? ` (${pendingTotal})` : ''}
            </button>
          ))}
        </div>

        <main className="flex-1 p-4 lg:p-8 max-w-[1360px] w-full mx-auto">
          {notice && (
            <div
              className={`mb-5 px-4 py-2.5 rounded-[4px] border text-[13px] flex items-center justify-between ${
                notice.tone === 'success'
                  ? 'border-[#22C55E]/30 bg-[#22C55E]/10 text-[#4ADE80]'
                  : 'border-[#EF4444]/30 bg-[#EF4444]/10 text-[#F87171]'
              }`}
            >
              <span>{notice.text}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-[12px] opacity-80 hover:opacity-100 ml-4"
              >
                Dismiss
              </button>
            </div>
          )}

          {section === 'verifications' && (
            <AdminVerifications
              pendingOrders={pendingOrders}
              pendingTopups={pendingTopups}
              loading={loadingPending}
              onRefresh={loadPending}
              onNotify={notify}
            />
          )}

          {section === 'queues' && (
            <AdminOrdersQueue onNotify={notify} onSyncPendingCount={loadPending} />
          )}

          {section === 'sync' && <AdminCatalogSync onNotify={notify} />}

          {section === 'packages' && <AdminPackages onNotify={notify} />}

          {section === 'categories' && <AdminCategories onNotify={notify} />}

          {section === 'customers' && <AdminCustomers onNotify={notify} />}

          {section === 'devices' && <AdminDevices onNotify={notify} />}

          {section === 'payments' && <AdminPaymentMethods onNotify={notify} />}

          {section === 'providers' && (
            <AdminProviders
              providers={providers}
              loading={loadingProviders}
              onRefresh={loadProviders}
            />
          )}

          {section === 'audit' && <AdminAuditLogs onNotify={notify} />}
        </main>
      </div>
    </div>
  );
}
