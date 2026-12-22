import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Lock } from 'lucide-react';
import { computeStockMap, db } from './db/db';
import { syncService } from './services/SyncService';
import { SupabaseRealtimeTransport } from './services/SupabaseSyncService';
import { useAuth } from './context/AuthContext';
import { usePreferences } from './context/PreferencesContext';
import { AppShell, type PageRoute } from './components/layout/AppShell';
import { DashboardPage } from './pages/DashboardPage';
import { CatalogPage } from './pages/CatalogPage';
import { TransferPage } from './pages/TransferPage';
import { HistoryPage } from './pages/HistoryPage';
import { PersonSummaryPage } from './pages/PersonSummaryPage';
import { SettingsPage } from './pages/SettingsPage';

function LoginView() {
  const { login } = useAuth();
  const { t } = usePreferences();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (login(password)) {
      setError('');
      setPassword('');
    } else {
      setError(t.auth.invalidPassword);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-slate-50 dark:bg-slate-950">
      <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-lg p-6">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-12 h-12 rounded-xl bg-blue-600/10 text-blue-600 dark:text-blue-400 flex items-center justify-center mb-3">
            <Lock className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">{t.auth.title}</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">{t.auth.subtitle}</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <input
            type="password"
            inputMode="numeric"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (error) setError('');
            }}
            placeholder={t.auth.passwordPlaceholder}
            autoFocus
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-4 py-3 text-center text-lg tracking-widest focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          {error && (
            <p className="text-sm text-red-600 dark:text-red-400 text-center">{error}</p>
          )}
          <button
            type="submit"
            className="w-full rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 transition-colors"
          >
            {t.auth.enter}
          </button>
        </form>
      </div>
    </div>
  );
}

export default function App() {
  const { isAuthenticated } = useAuth();
  const [activePage, setActivePage] = useState<PageRoute>('dashboard');
  const [openCreateToken, setOpenCreateToken] = useState(0);

  useEffect(() => {
    if (!isAuthenticated) {
      syncService.detachTransport();
      return;
    }
    const transport = new SupabaseRealtimeTransport();
    void syncService.attachTransport(transport);
    return () => {
      syncService.detachTransport();
    };
  }, [isAuthenticated]);

  const handleQuickNewProduct = () => {
    setActivePage('catalog');
    setOpenCreateToken((n) => n + 1);
  };

  const items = useLiveQuery(() => db.items.toArray(), [], []);
  const transfers = useLiveQuery(() => db.transfers.toArray(), [], []);
  const transferItems = useLiveQuery(() => db.transfer_items.toArray(), [], []);

  const stockMap = useMemo(
    () => computeStockMap(items, transfers, transferItems),
    [items, transfers, transferItems]
  );

  const lowStockCount = useMemo(
    () => Array.from(stockMap.values()).filter((info) => info.isLowStock).length,
    [stockMap]
  );

  if (!isAuthenticated) {
    return <LoginView />;
  }

  return (
    <AppShell
      activePage={activePage}
      onNavigate={setActivePage}
      lowStockCount={lowStockCount}
    >
      {activePage === 'dashboard' && (
        <DashboardPage
          items={items}
          stockMap={stockMap}
          transfers={transfers}
          transferItems={transferItems}
          onNavigate={setActivePage}
          onQuickNewProduct={handleQuickNewProduct}
        />
      )}
      {activePage === 'catalog' && (
        <CatalogPage
          items={items}
          stockMap={stockMap}
          openCreateToken={openCreateToken}
        />
      )}
      {activePage === 'transfer' && (
        <TransferPage items={items} stockMap={stockMap} transfers={transfers} />
      )}
      {activePage === 'history' && (
        <HistoryPage
          items={items}
          transfers={transfers}
          transferItems={transferItems}
        />
      )}
      {activePage === 'summary' && (
        <PersonSummaryPage
          items={items}
          transfers={transfers}
          transferItems={transferItems}
        />
      )}
      {activePage === 'settings' && <SettingsPage />}
    </AppShell>
  );
}
