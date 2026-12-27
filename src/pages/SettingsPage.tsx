import React, { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Globe,
  Sun,
  Moon,
  Download,
  Upload,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  LogOut,
  Wifi,
  RefreshCw,
  CloudUpload,
} from 'lucide-react';
import { usePreferences } from '../context/PreferencesContext';
import { useAuth } from '../context/AuthContext';
import { exportBackupZip, importBackupZip } from '../db/backup';
import { clearLocalDeviceData } from '../db/db';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { syncService, type SyncStatusState } from '../services/SyncService';
import {
  migrateLocalDataToSupabase,
  type MigrationResult,
} from '../services/SupabaseSyncService';
import { formatDateTime } from '../utils/formatters';

export const SettingsPage: React.FC = () => {
  const { language, setLanguage, theme, setTheme, t } = usePreferences();
  const { logout } = useAuth();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null
  );
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [syncState, setSyncState] = useState<SyncStatusState>(() => syncService.getStatus());
  const [migrating, setMigrating] = useState(false);
  const [migrationResult, setMigrationResult] = useState<MigrationResult | null>(null);

  useEffect(() => syncService.subscribe(setSyncState), []);

  const handleMigrateToSupabase = async () => {
    setMigrating(true);
    setMigrationResult(null);
    try {
      const res = await migrateLocalDataToSupabase();
      setMigrationResult(res);
    } catch (err) {
      setMigrationResult({
        itemsUploaded: 0,
        movementsUploaded: 0,
        imagesUploaded: 0,
        errors: [err instanceof Error ? err.message : String(err)],
      });
    } finally {
      setMigrating(false);
    }
  };

  const handleExportZip = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const filename = await exportBackupZip();
      setStatusMsg({ kind: 'success', text: `${t.common.success}: ${filename}` });
    } catch {
      setStatusMsg({ kind: 'error', text: t.common.error });
    } finally {
      setBusy(false);
    }
  };

  const handleImportZip = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await importBackupZip(file, 'merge');
      setStatusMsg({
        kind: 'success',
        text: `${t.settings.importSuccess} (+${res.totalApplied})`,
      });
    } catch {
      setStatusMsg({ kind: 'error', text: t.settings.importError });
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleConfirmClearDevice = async () => {
    setConfirmClearOpen(false);
    setBusy(true);
    try {
      await clearLocalDeviceData();
      logout();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t.settings.title}</h1>
      </div>

      {statusMsg && (
        <div
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-sm ${
            statusMsg.kind === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/60 text-emerald-700 dark:text-emerald-300'
              : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300'
          }`}
        >
          {statusMsg.kind === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {/* Language & Theme */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-5">
        <h2 className="font-bold text-base">{t.settings.appearance}</h2>

        <div>
          <label className="flex items-center gap-2 text-xs font-semibold mb-2 text-slate-600 dark:text-slate-400">
            <Globe className="w-4 h-4" />
            <span>{t.settings.language}</span>
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setLanguage('es')}
              className={`rounded-xl px-4 py-3 text-sm font-semibold border transition-colors ${
                language === 'es'
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {t.settings.spanish}
            </button>
            <button
              type="button"
              onClick={() => setLanguage('zh')}
              className={`rounded-xl px-4 py-3 text-sm font-semibold border transition-colors ${
                language === 'zh'
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {t.settings.chinese}
            </button>
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold mb-2 text-slate-600 dark:text-slate-400">
            {t.settings.theme}
          </label>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setTheme('light')}
              className={`flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold border transition-colors ${
                theme === 'light'
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Sun className="w-4 h-4" />
              <span>{t.settings.lightMode}</span>
            </button>
            <button
              type="button"
              onClick={() => setTheme('dark')}
              className={`flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold border transition-colors ${
                theme === 'dark'
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Moon className="w-4 h-4" />
              <span>{t.settings.darkMode}</span>
            </button>
          </div>
        </div>
      </section>

      {/* P2P Sync Status */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wifi className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <h2 className="font-bold text-base">{t.sync.title}</h2>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 self-start sm:self-auto px-2.5 py-1 rounded-full text-xs font-bold ${
              syncState.status === 'connected' && syncState.pendingCount === 0
                ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                : syncState.status === 'syncing' || syncState.status === 'connecting' || syncState.pendingCount > 0
                ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                : syncState.status === 'error'
                ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
            }`}
          >
            {syncState.status === 'syncing'
              ? t.sync.syncing
              : syncState.status === 'connecting'
              ? t.sync.connecting
              : syncState.status === 'error'
              ? t.sync.error
              : syncState.status === 'connected'
              ? syncState.pendingCount > 0
                ? `${t.sync.pendingLabel}: ${syncState.pendingCount}`
                : t.sync.connected
              : syncState.pendingCount > 0
              ? `${t.sync.disconnected} (${syncState.pendingCount})`
              : t.sync.disconnected}
          </span>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400">{t.sync.hint}</p>

        {syncState.pendingCount > 0 && (
          <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
            {t.sync.pendingLabel}: {syncState.pendingCount}
          </p>
        )}

        {syncState.lastSyncedAt && (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {t.sync.lastSync}: <strong>{formatDateTime(syncState.lastSyncedAt, language)}</strong>
          </p>
        )}

        {syncState.lastError && (
          <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 px-3 py-2">
            <p className="text-[11px] font-semibold text-red-700 dark:text-red-300">
              {t.sync.networkError}:
            </p>
            <p className="text-xs text-red-600 dark:text-red-400 font-mono break-all mt-0.5">
              {syncState.lastError}
            </p>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void syncService.syncNow()}
            disabled={syncState.status === 'syncing' || migrating}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-blue-200 dark:border-blue-800/70 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 font-semibold px-4 py-2 text-sm disabled:opacity-50 transition-colors"
          >
            <RefreshCw
              className={`w-4 h-4 ${syncState.status === 'syncing' ? 'animate-spin' : ''}`}
            />
            <span>{t.sync.syncNow}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleMigrateToSupabase()}
            disabled={migrating}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-4 py-2 text-sm disabled:opacity-50 transition-colors"
          >
            <CloudUpload className={`w-4 h-4 ${migrating ? 'animate-bounce' : ''}`} />
            <span>{migrating ? t.sync.migrating : t.sync.migrateBtn}</span>
          </button>
        </div>

        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          {t.sync.migrateDesc}
        </p>

        {migrationResult && (
          <div
            className={`rounded-xl border px-3.5 py-2.5 text-xs space-y-1 ${
              migrationResult.errors.length === 0
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/60 text-emerald-800 dark:text-emerald-200'
                : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900/60 text-amber-800 dark:text-amber-200'
            }`}
          >
            <p className="font-bold">
              {t.sync.migrateSuccess}{' '}
              {migrationResult.itemsUploaded} items · {migrationResult.movementsUploaded} movements · {migrationResult.imagesUploaded} WebP
            </p>
            {migrationResult.errors.map((e, idx) => (
              <p key={idx} className="font-mono text-red-600 dark:text-red-400 break-all">
                • {e}
              </p>
            ))}
          </div>
        )}
      </section>

      {/* Backup .zip */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div>
          <h2 className="font-bold text-base">{t.settings.backupTitle}</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            {t.settings.backupDesc}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={handleExportZip}
            className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold px-4 py-3 text-sm transition-colors"
          >
            <Download className="w-4 h-4" />
            <span>{t.settings.exportBackup}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 font-semibold px-4 py-3 text-sm transition-colors"
          >
            <Upload className="w-4 h-4" />
            <span>{t.settings.importBackup}</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,application/zip"
            onChange={handleImportZip}
            className="hidden"
          />
        </div>
      </section>

      {/* Logout (mobile convenience) */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5">
        <button
          type="button"
          onClick={logout}
          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold px-5 py-2.5 text-sm transition-colors"
        >
          <LogOut className="w-4 h-4" />
          <span>{t.auth.logout}</span>
        </button>
      </section>

      {/* Danger Zone: Clear Local Device Data */}
      <section className="rounded-2xl bg-red-50/70 dark:bg-red-950/20 border border-red-200 dark:border-red-900/60 p-5 space-y-3">
        <h2 className="font-bold text-base text-red-700 dark:text-red-400">
          {t.settings.dangerZone}
        </h2>
        <p className="text-sm text-red-600/90 dark:text-red-300/90">
          {t.settings.clearDeviceDesc}
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => setConfirmClearOpen(true)}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-semibold px-4 py-2.5 text-sm transition-colors"
        >
          <Trash2 className="w-4 h-4" />
          <span>{t.settings.clearDeviceBtn}</span>
        </button>
      </section>

      <ConfirmDialog
        open={confirmClearOpen}
        title={t.settings.clearDeviceBtn}
        body={t.settings.clearDeviceConfirm}
        confirmLabel={t.settings.clearDeviceBtn}
        cancelLabel={t.common.cancel}
        onConfirm={handleConfirmClearDevice}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
};
