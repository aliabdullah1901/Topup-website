import { useCallback, useEffect, useState } from 'react';
import {
  CheckSquare,
  CreditCard,
  FileText,
  FolderTree,
  GitCompare,
  Layers,
  LogOut,
  Megaphone,
  Menu,
  RefreshCw,
  SlidersHorizontal,
  Smartphone,
  TrendingUp,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { apiFetch, ApiError } from '../lib/api';
import { fetchPublicManualNotices } from '../lib/noticeUtils';
import type {
  AdminOrder,
  AdminSessionUser,
  PendingTopup,
  ProviderBalances,
  PublicManualNoticesResponse,
} from '../types/portal';
import { ManualNoticesBanner } from './ManualNoticesBanner';
import { AdminAlertsControl } from './admin/AdminAlertsControl';
import { AdminAuditLogs } from './admin/AdminAuditLogs';
import { AdminCatalogSync } from './admin/AdminCatalogSync';
import { AdminCategories } from './admin/AdminCategories';
import { AdminCustomers } from './admin/AdminCustomers';
import { AdminDevices } from './admin/AdminDevices';
import { AdminManualNotices } from './admin/AdminManualNotices';
import { AdminOrdersQueue } from './admin/AdminOrdersQueue';
import { AdminPackages } from './admin/AdminPackages';
import { AdminPaymentMethods } from './admin/AdminPaymentMethods';
import { AdminProfitNetWorth } from './admin/AdminProfitNetWorth';
import { AdminProviders } from './admin/AdminProviders';
import { AdminVerifications } from './admin/AdminVerifications';

interface AdminDashboardProps {
  user: AdminSessionUser;
  onLogout: () => void;
}

type AdminSection =
  | 'profit'
  | 'verifications'
  | 'queues'
  | 'notices'
  | 'sync'
  | 'packages'
  | 'categories'
  | 'customers'
  | 'devices'
  | 'payments'
  | 'providers'
  | 'audit';

const NAV_ITEMS: Array<{ key: AdminSection; label: string; icon: typeof CheckSquare }> = [
  { key: 'profit', label: 'Profit & Worth', icon: TrendingUp },
  { key: 'verifications', label: 'Approvals', icon: CheckSquare },
  { key: 'queues', label: 'Orders & Chat', icon: Layers },
  { key: 'notices', label: 'Manual Notices', icon: Megaphone },
  { key: 'sync', label: 'All Items', icon: GitCompare },
  { key: 'packages', label: 'Products & Prices', icon: SlidersHorizontal },
  { key: 'categories', label: 'Categories', icon: FolderTree },
  { key: 'customers', label: 'Customers', icon: Users },
  { key: 'devices', label: 'Devices', icon: Smartphone },
  { key: 'payments', label: 'Payment Details', icon: CreditCard },
  { key: 'providers', label: 'Balances', icon: Wallet },
  { key: 'audit', label: 'Audit Logs', icon: FileText },
];

function readInitialAdminSection(): AdminSection {
  if (typeof window === 'undefined') return 'verifications';
  const param = new URLSearchParams(window.location.search).get('section');
  if (param && NAV_ITEMS.some((item) => item.key === param)) {
    return param as AdminSection;
  }
  return 'verifications';
}

export function AdminDashboard({ user, onLogout }: AdminDashboardProps) {
  const [section, setSection] = useState<AdminSection>(readInitialAdminSection);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pendingOrders, setPendingOrders] = useState<AdminOrder[]>([]);
  const [pendingTopups, setPendingTopups] = useState<PendingTopup[]>([]);
  const [manualQueueCount, setManualQueueCount] = useState(0);
  const [loadingPending, setLoadingPending] = useState(true);
  const [providers, setProviders] = useState<ProviderBalances | null>(null);
  const [loadingProviders, setLoadingProviders] = useState(false);
  const [siteNotices, setSiteNotices] = useState<PublicManualNoticesResponse | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const notify = useCallback((tone: 'success' | 'error', text: string) => {
    setNotice({ tone, text });
  }, []);

  const loadSiteNotices = useCallback(async () => {
    const res = await fetchPublicManualNotices();
    setSiteNotices(res);
  }, []);

  const loadPending = useCallback(async () => {
    setLoadingPending(true);
    try {
      const res = await apiFetch<{
        pendingOrders: AdminOrder[];
        pendingTopups: PendingTopup[];
        navCounts?: { pendingVerifications: number; manualQueueCount: number };
      }>('/api/v1/admin/verifications/pending');
      setPendingOrders(res.pendingOrders);
      setPendingTopups(res.pendingTopups);
      if (typeof res.navCounts?.manualQueueCount === 'number') {
        setManualQueueCount(res.navCounts.manualQueueCount);
      }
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
    loadSiteNotices();
  }, [loadPending, loadProviders, loadSiteNotices]);

  useEffect(() => {
    const handler = () => {
      loadSiteNotices();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') loadSiteNotices();
    };
    window.addEventListener('candy:notices-updated', handler);
    window.addEventListener('focus', handler);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('candy:notices-updated', handler);
      window.removeEventListener('focus', handler);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadSiteNotices]);

  const pendingTotal = pendingOrders.length + pendingTopups.length;
  const activeNav = NAV_ITEMS.find((n) => n.key === section)!;
  const anyLowBalance = Boolean(
    providers?.ragner.lowBalance || providers?.th.lowBalance || providers?.gorib.lowBalance
  );

  function selectSection(next: AdminSection) {
    setSection(next);
    setDrawerOpen(false);
  }

  function renderSidebarContent(isDrawer = false) {
    return (
      <>
        <div className="h-14 px-5 border-b border-[#22242A] flex items-center justify-between shrink-0">
          <span className="text-[15px] font-semibold tracking-tight text-[#F4F4F5]">
            Candy E Store
          </span>
          {isDrawer ? (
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label="Close navigation menu"
              className="w-8 h-8 rounded-[4px] flex items-center justify-center text-[#A1A5B0] hover:text-[#F4F4F5]"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <span className="text-[11px] font-mono text-[#8E929E]">{user.username}</span>
          )}
        </div>

        <nav className="flex-1 p-2.5 space-y-0.5 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => selectSection(item.key)}
                className={`w-full min-h-[42px] lg:min-h-0 lg:h-9 px-3 rounded-[4px] text-[13px] font-medium flex items-center justify-between transition-colors ${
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
                {item.key === 'queues' && manualQueueCount > 0 && (
                  <span className="font-mono text-[11px] tabular-nums text-[#93C5FD] ml-2">
                    {manualQueueCount}
                  </span>
                )}
                {item.key === 'providers' && anyLowBalance && (
                  <span className="font-mono text-[10px] text-[#FBBF24] ml-2">LOW</span>
                )}
              </button>
            );
          })}
        </nav>

        <AdminAlertsControl onNotify={notify} />

        <button
          type="button"
          onClick={() => selectSection('providers')}
          className="p-4 border-t border-[#22242A] text-[12px] text-[#8E929E] hover:bg-[#1A1C21] transition-colors space-y-1.5 text-left shrink-0"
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

        {isDrawer && (
          <div className="p-3 border-t border-[#22242A] shrink-0">
            <button
              type="button"
              onClick={onLogout}
              className="w-full h-10 text-[13px] font-medium text-[#FCA5A5] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] flex items-center justify-center gap-2"
            >
              <LogOut className="w-4 h-4" />
              Logout ({user.username})
            </button>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#F4F4F5] flex flex-col lg:flex-row overflow-x-hidden">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-[236px] lg:shrink-0 flex-col bg-[#131417] border-r border-[#22242A]">
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile / Tablet Slide-Over Drawer */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-black/70 flex"
          onClick={() => setDrawerOpen(false)}
        >
          <aside
            onClick={(e) => e.stopPropagation()}
            className="w-[272px] max-w-[82vw] h-full bg-[#131417] border-r border-[#22242A] flex flex-col"
          >
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 sticky top-0 z-30 border-b border-[#22242A] bg-[#131417] px-3 sm:px-4 lg:px-8 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden relative w-10 h-10 -ml-1 rounded-[4px] flex items-center justify-center text-[#D4D6DC] hover:bg-[#1A1C21] shrink-0"
            >
              <Menu className="w-5 h-5" />
              {pendingTotal + manualQueueCount > 0 && (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#FBBF24]" />
              )}
            </button>
            <span className="hidden lg:inline text-[13px] text-[#8E929E] whitespace-nowrap">
              Admin
            </span>
            <span className="hidden lg:inline text-[#3E424C]">/</span>
            <span className="text-[14px] lg:text-[13px] font-semibold lg:font-medium text-[#F4F4F5] truncate">
              {activeNav.label}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                loadPending();
                loadProviders();
              }}
              aria-label="Refresh counts"
              className="h-9 px-2.5 text-[12px] font-medium text-[#A1A5B0] hover:text-[#F4F4F5] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingPending ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="hidden sm:flex h-9 px-3 text-[12px] font-medium text-[#A1A5B0] hover:text-[#F4F4F5] bg-[#0B0C0E] border border-[#22242A] rounded-[4px] items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              Logout
            </button>
          </div>
        </header>

        <main className="flex-1 p-3 sm:p-4 lg:p-8 max-w-[1360px] w-full mx-auto min-w-0">
          {siteNotices?.enabled && siteNotices.items.length > 0 && (
            <ManualNoticesBanner items={siteNotices.items} compact className="mb-4" />
          )}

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
                className="text-[12px] opacity-80 hover:opacity-100 ml-4 shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {section === 'profit' && <AdminProfitNetWorth onNotify={notify} />}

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

          {section === 'notices' && <AdminManualNotices onNotify={notify} />}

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
