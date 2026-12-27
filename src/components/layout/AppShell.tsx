import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Package,
  ArrowLeftRight,
  History,
  Users,
  Settings,
  LogOut,
  Sun,
  Moon,
  RefreshCw,
} from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';
import { useAuth } from '../../context/AuthContext';
import { syncService, type SyncStatusState } from '../../services/SyncService';

export type PageRoute =
  | 'dashboard'
  | 'catalog'
  | 'transfer'
  | 'history'
  | 'summary'
  | 'settings';

interface AppShellProps {
  activePage: PageRoute;
  onNavigate: (page: PageRoute) => void;
  lowStockCount: number;
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  activePage,
  onNavigate,
  lowStockCount,
  children,
}) => {
  const { t, theme, toggleTheme, language, setLanguage } = usePreferences();
  const { logout } = useAuth();
  const [syncState, setSyncState] = useState<SyncStatusState>(() => syncService.getStatus());

  useEffect(() => syncService.subscribe(setSyncState), []);

  const syncDotClass =
    syncState.status === 'syncing'
      ? 'bg-amber-500 animate-pulse'
      : syncState.status === 'connecting'
      ? 'bg-amber-400 animate-pulse'
      : syncState.status === 'error'
      ? 'bg-red-500'
      : syncState.status === 'connected'
      ? syncState.pendingCount > 0
        ? 'bg-amber-500'
        : 'bg-emerald-500'
      : 'bg-slate-400';

  const syncLabel =
    syncState.status === 'syncing'
      ? t.sync.syncing
      : syncState.status === 'connecting'
      ? t.sync.connecting
      : syncState.status === 'error'
      ? t.sync.error
      : syncState.status === 'connected'
      ? syncState.pendingCount > 0
        ? `${t.sync.connected} (${syncState.pendingCount})`
        : t.sync.connected
      : syncState.pendingCount > 0
      ? `${t.sync.disconnected} (${syncState.pendingCount})`
      : t.sync.disconnected;

  const navItems: { id: PageRoute; label: string; icon: React.ComponentType<{ className?: string }>; badge?: number }[] = [
    { id: 'dashboard', label: t.nav.dashboard, icon: LayoutDashboard, badge: lowStockCount > 0 ? lowStockCount : undefined },
    { id: 'catalog', label: t.nav.catalog, icon: Package },
    { id: 'transfer', label: t.nav.transfer, icon: ArrowLeftRight },
    { id: 'history', label: t.nav.history, icon: History },
    { id: 'summary', label: t.nav.summary, icon: Users },
    { id: 'settings', label: t.nav.settings, icon: Settings },
  ];

  return (
    <div className="min-h-screen flex flex-col lg:flex-row overflow-x-hidden bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Sidebar (Desktop) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 z-20">
        <div className="flex items-center gap-2.5 px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-sm">
            <Package className="w-5 h-5" />
          </div>
          <span className="font-bold text-lg tracking-tight">{t.appName}</span>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  active
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="w-5 h-5" />
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span
                    className={`min-w-5 h-5 px-1.5 rounded-full text-xs font-bold flex items-center justify-center ${
                      active ? 'bg-white text-red-600' : 'bg-red-500 text-white'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs font-medium px-1">
              <span className="flex items-center gap-2 min-w-0">
                <span className={`w-2 h-2 rounded-full shrink-0 ${syncDotClass}`} />
                <span className="truncate">{syncLabel}</span>
              </span>
              <button
                type="button"
                onClick={() => void syncService.syncNow()}
                disabled={syncState.status === 'syncing'}
                title={t.sync.syncNow}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60 disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3 h-3 shrink-0 ${
                    syncState.status === 'syncing' ? 'animate-spin' : ''
                  }`}
                />
                <span>Sync</span>
              </button>
            </div>
            {syncState.lastError && (
              <p
                className="px-1 text-[10px] leading-tight text-red-600 dark:text-red-400 break-all"
                title={syncState.lastError}
              >
                {syncState.lastError}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setLanguage(language === 'es' ? 'zh' : 'es')}
              className="flex-1 rounded-xl px-3 py-2 text-xs font-semibold border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {language === 'es' ? 'ES / 中文' : '中文 / ES'}
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              className="rounded-xl p-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label={t.settings.theme}
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
          <button
            type="button"
            onClick={logout}
            className="w-full flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-medium text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/50 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
          >
            <LogOut className="w-4 h-4" />
            <span>{t.auth.logout}</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col lg:pl-64 min-h-screen">
        {/* Mobile Header */}
        <header className="lg:hidden sticky top-0 z-20 flex items-center justify-between px-4 py-3 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center">
              <Package className="w-4 h-4" />
            </div>
            <span className="font-bold text-base">{t.appName}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void syncService.syncNow()}
              title={`${t.sync.syncNow} — ${syncLabel}`}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold border border-slate-200 dark:border-slate-700"
            >
              <span className={`w-2 h-2 rounded-full ${syncDotClass}`} />
              <span>{syncState.pendingCount > 0 ? syncState.pendingCount : syncState.status === 'connected' ? 'OK' : '0'}</span>
              <RefreshCw
                className={`w-3 h-3 text-slate-500 ${
                  syncState.status === 'syncing' ? 'animate-spin' : ''
                }`}
              />
            </button>
            <button
              type="button"
              onClick={() => setLanguage(language === 'es' ? 'zh' : 'es')}
              className="rounded-lg px-2 py-1 text-xs font-semibold border border-slate-200 dark:border-slate-700"
            >
              {language === 'es' ? 'ES' : '中文'}
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              className="rounded-lg p-1.5 border border-slate-200 dark:border-slate-700"
              aria-label={t.settings.theme}
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        <main className="flex-1 w-full max-w-6xl mx-auto px-3 py-4 pb-24 sm:px-4 lg:p-6 lg:pb-8">
          {children}
        </main>
      </div>

      {/* Bottom Navigation (Mobile) */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-t border-slate-200 dark:border-slate-800 pb-[env(safe-area-inset-bottom)]">
        <div className="grid grid-cols-6">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`relative flex flex-col items-center justify-center min-h-[56px] py-2 px-0.5 gap-0.5 text-[10px] leading-tight font-medium transition-colors ${
                  active
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <div className="relative">
                  <Icon className="w-5 h-5" />
                  {item.badge !== undefined && (
                    <span className="absolute -top-1.5 -right-2 min-w-4 h-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center">
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </div>
                <span className="truncate max-w-full">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
