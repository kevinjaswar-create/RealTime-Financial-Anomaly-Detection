import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Database,
  FileText,
  GitBranch,
  LayoutDashboard,
  LogOut,
  Menu,
  RefreshCw,
  Search,
  Shield,
  Upload,
  User,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtime } from '../context/RealtimeContext.tsx';
import type { PageRoute } from '../lib/types.ts';

interface NavGroup {
  label: string;
  items: { route: PageRoute; label: string; icon: React.ComponentType<{ className?: string }>; adminOnly?: boolean }[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Overview',
    items: [{ route: 'dashboard', label: 'Dashboard', icon: LayoutDashboard }],
  },
  {
    label: 'Data Pipeline',
    items: [
      { route: 'upload', label: 'Transaction Upload', icon: Upload },
      { route: 'records', label: 'Transaction Records', icon: Database },
      { route: 'analysis', label: 'Transaction Analysis', icon: Search },
    ],
  },
  {
    label: 'Detection & Drift',
    items: [
      { route: 'anomaly-detection', label: 'Anomaly Detection', icon: Shield },
      { route: 'drift', label: 'Drift Monitoring', icon: Activity },
      { route: 'adaptive', label: 'Adaptive Learning', icon: RefreshCw },
      { route: 'alerts', label: 'Alert Management', icon: AlertTriangle },
    ],
  },
  {
    label: 'Research & Analysis',
    items: [
      { route: 'evaluation', label: 'Model Evaluation', icon: BarChart3 },
      { route: 'reports', label: 'Research Reports', icon: FileText },
    ],
  },
  {
    label: 'Account',
    items: [
      { route: 'profile', label: 'User Profile', icon: User },
      { route: 'admin-users', label: 'User Management', icon: Users, adminOnly: true },
    ],
  },
];

const ROUTE_TITLES: Record<PageRoute, { section: string; page: string }> = {
  login: { section: 'Access', page: 'Sign In' },
  register: { section: 'Access', page: 'Register' },
  dashboard: { section: 'Overview', page: 'Main Dashboard' },
  upload: { section: 'Data Pipeline', page: 'Transaction Upload' },
  records: { section: 'Data Pipeline', page: 'Transaction Records' },
  analysis: { section: 'Data Pipeline', page: 'Transaction Analysis' },
  'anomaly-detection': { section: 'Detection & Drift', page: 'Anomaly Detection' },
  drift: { section: 'Detection & Drift', page: 'Concept Drift Monitoring' },
  adaptive: { section: 'Detection & Drift', page: 'Adaptive Learning' },
  alerts: { section: 'Detection & Drift', page: 'Alert Management' },
  evaluation: { section: 'Research & Analysis', page: 'Model Evaluation' },
  reports: { section: 'Research & Analysis', page: 'Research Reports' },
  profile: { section: 'Account', page: 'User Profile' },
  'admin-users': { section: 'Account', page: 'Admin & User Management' },
};

export function Layout({
  route,
  onNavigate,
  children,
}: {
  route: PageRoute;
  onNavigate: (next: PageRoute) => void;
  children: React.ReactNode;
}) {
  const { user, logout } = useAuth();
  const { connected, streamRunning, trainingProgress, toasts, dismissToast } = useRealtime();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const crumb = ROUTE_TITLES[route];

  const handleNav = (r: PageRoute) => {
    onNavigate(r);
    setDrawerOpen(false);
  };

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#0B1526] text-[#CBD5E1] w-64 select-none">
      <div className="px-5 h-16 flex items-center gap-2.5 border-b border-[#1E293B]">
        <GitBranch className="w-5 h-5 text-[#60A5FA] shrink-0" />
        <span className="text-base font-semibold tracking-tight text-white whitespace-nowrap">
          SentinelSSL
        </span>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {NAV_GROUPS.map((group) => {
          const visibleItems = group.items.filter(
            (item) => !item.adminOnly || user?.role === 'admin',
          );
          if (visibleItems.length === 0) return null;
          return (
            <div key={group.label}>
              <div className="px-2.5 mb-1.5 text-[11px] font-medium text-[#64748B]">
                {group.label}
              </div>
              <ul className="space-y-0.5">
                {visibleItems.map((item) => {
                  const Icon = item.icon;
                  const active = route === item.route;
                  return (
                    <li key={item.route}>
                      <button
                        type="button"
                        onClick={() => handleNav(item.route)}
                        className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] font-medium whitespace-nowrap text-left cursor-pointer ${
                          active
                            ? 'bg-[#1E3252] text-white'
                            : 'text-[#94A3B8] hover:text-white hover:bg-[#13223A]'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>

      <div className="p-4 border-t border-[#1E293B]">
        <div className="text-xs font-medium text-white truncate">{user?.displayName}</div>
        <div className="text-[11px] text-[#94A3B8] truncate mt-0.5">
          {user?.email} · {user?.role}
        </div>
        <button
          type="button"
          onClick={logout}
          className="mt-3 w-full flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-[#CBD5E1] border border-[#334155] rounded-md hover:bg-[#13223A] hover:text-white cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign Out
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] text-[#0F172A]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex shrink-0 fixed inset-y-0 left-0 z-30">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {drawerOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="fixed inset-0 bg-[#0F172A]/50" onClick={() => setDrawerOpen(false)} />
          <div className="relative z-10 flex h-full">
            {sidebarContent}
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="absolute top-3 right-3 p-1.5 text-[#CBD5E1] hover:text-white"
              aria-label="Close navigation"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 lg:pl-64">
        <header className="sticky top-0 z-20 h-16 bg-white border-b border-[#E2E8F0] px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="lg:hidden p-1.5 -ml-1.5 text-[#334155] hover:bg-[#F1F5F9] rounded-md"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-[#64748B] whitespace-nowrap hidden sm:inline">{crumb.section}</span>
              <span className="text-[#CBD5E1] hidden sm:inline">/</span>
              <span className="font-semibold text-[#0F172A] truncate">{crumb.page}</span>
            </div>
          </div>

          <div className="flex items-center gap-4 text-xs shrink-0">
            {trainingProgress && (
              <span className="font-mono tabular-nums text-[#1D4ED8] whitespace-nowrap hidden md:inline">
                Training {trainingProgress.epoch}/{trainingProgress.totalEpochs}
              </span>
            )}
            <span className={`font-medium whitespace-nowrap ${connected ? 'text-[#15803D]' : 'text-[#64748B]'}`}>
              {connected ? (streamRunning ? 'Stream Active' : 'Socket Connected') : 'Reconnecting'}
            </span>
          </div>
        </header>

        <main className="flex-1 w-full max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-8 py-6">
          {children}
        </main>
      </div>

      {/* Live Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0">
          {toasts.map((t) => {
            const border =
              t.tone === 'danger'
                ? 'border-[#FCA5A5]'
                : t.tone === 'warning'
                  ? 'border-[#FCD34D]'
                  : t.tone === 'success'
                    ? 'border-[#86EFAC]'
                    : 'border-[#BFDBFE]';
            return (
              <div
                key={t.id}
                className={`pointer-events-auto bg-white border ${border} rounded-md p-3.5 shadow-sm flex items-start justify-between gap-3`}
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#0F172A]">{t.title}</div>
                  {t.detail && <div className="mt-0.5 text-xs text-[#475569]">{t.detail}</div>}
                </div>
                <button
                  type="button"
                  onClick={() => dismissToast(t.id)}
                  className="text-[#94A3B8] hover:text-[#334155] shrink-0"
                  aria-label="Dismiss notification"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
