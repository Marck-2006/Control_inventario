import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Package,
  Clock,
  CheckCircle2,
  ArrowRight,
  Plus,
  SlidersHorizontal,
  Download,
  FileSpreadsheet,
  FileText,
  FolderArchive,
  X,
} from 'lucide-react';
import type { Item, ItemStockInfo, Transfer, TransferItem } from '../types';
import { usePreferences } from '../context/PreferencesContext';
import {
  formatDateTime,
  formatQuantityLabel,
  startOfDay,
  endOfDay,
} from '../utils/formatters';
import type { PageRoute } from '../components/layout/AppShell';
import { AdjustStockModal } from '../components/ui/AdjustStockModal';
import {
  buildSummaryReportData,
  exportCatalogToExcel,
  exportCatalogToPdf,
  exportLowStockToExcel,
  exportLowStockToPdf,
  exportReportToExcel,
  exportReportToPdf,
} from '../services/exportService';
import { getEffectiveMinStock } from '../db/db';
import { exportBackupZip } from '../db/backup';

interface DashboardPageProps {
  items: Item[];
  stockMap: Map<string, ItemStockInfo>;
  transfers: Transfer[];
  transferItems: TransferItem[];
  onNavigate: (page: PageRoute) => void;
  onQuickNewProduct: () => void;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  items,
  stockMap,
  transfers,
  transferItems,
  onNavigate,
  onQuickNewProduct,
}) => {
  const { t, language } = usePreferences();
  const [adjustTarget, setAdjustTarget] = useState<Item | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportingZip, setExportingZip] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const handleQuickExcel = () => {
    const report = buildSummaryReportData(transfers, transferItems, items, { type: 'ALL' });
    exportReportToExcel(report, language, t);
    setExportMenuOpen(false);
  };

  const handleQuickPdf = () => {
    const report = buildSummaryReportData(transfers, transferItems, items, { type: 'ALL' });
    exportReportToPdf(report, language, t);
    setExportMenuOpen(false);
  };

  const handleCatalogExport = (format: 'xlsx' | 'pdf') => {
    if (format === 'xlsx') exportCatalogToExcel(items, stockMap, language, t);
    else exportCatalogToPdf(items, stockMap, language, t);
    setExportMenuOpen(false);
  };

  const handleLowStockExport = (format: 'xlsx' | 'pdf') => {
    const res =
      format === 'xlsx'
        ? exportLowStockToExcel(items, stockMap, language, t)
        : exportLowStockToPdf(items, stockMap, language, t);
    setExportMenuOpen(false);
    if (!res) {
      setNotice(t.catalog.noLowStockToExport);
    }
  };

  const handleQuickZip = async () => {
    setExportingZip(true);
    try {
      await exportBackupZip();
    } finally {
      setExportingZip(false);
      setExportMenuOpen(false);
    }
  };

  const activeItems = items.filter((i) => !i.is_deleted);
  const activeItemIds = new Set(activeItems.map((i) => i.id));
  const lowStockItems = Array.from(stockMap.values())
    .filter((info) => info.isLowStock)
    .sort((a, b) => a.stock - b.stock);

  const linesByTransfer = new Map<string, TransferItem[]>();
  for (const line of transferItems) {
    if (line.is_deleted || !activeItemIds.has(line.item_id)) continue;
    const arr = linesByTransfer.get(line.transfer_id) ?? [];
    arr.push(line);
    linesByTransfer.set(line.transfer_id, arr);
  }

  const todayStart = startOfDay();
  const todayEnd = endOfDay();
  const todayTransfers = transfers
    .filter(
      (tr) =>
        !tr.is_deleted &&
        tr.timestamp >= todayStart &&
        tr.timestamp <= todayEnd &&
        (linesByTransfer.get(tr.id)?.length ?? 0) > 0
    )
    .sort((a, b) => b.timestamp - a.timestamp);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t.dashboard.title}</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">{t.appName}</p>
        </div>
        <button
          type="button"
          onClick={onQuickNewProduct}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold px-4 py-2.5 text-sm shadow-sm transition-colors"
        >
          <Plus className="w-4 h-4" />
          <span>{t.catalog.newItem}</span>
        </button>
      </div>

      {notice && (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 px-4 py-2.5 text-sm text-amber-800 dark:text-amber-300">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="p-1 rounded hover:bg-amber-100 dark:hover:bg-amber-900/40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <button
          type="button"
          onClick={() => onNavigate('catalog')}
          className="text-left rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs hover:border-blue-400 dark:hover:border-blue-600 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-slate-500 dark:text-slate-400">
              {t.dashboard.totalItems}
            </span>
            <div className="w-9 h-9 rounded-xl bg-blue-100 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <Package className="w-5 h-5" />
            </div>
          </div>
          <p className="mt-3 text-3xl font-bold">{activeItems.length}</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('catalog')}
          className={`text-left rounded-2xl border p-5 shadow-xs transition-colors ${
            lowStockItems.length > 0
              ? 'bg-red-50/70 dark:bg-red-950/25 border-red-200 dark:border-red-900/60'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
          }`}
        >
          <div className="flex items-center justify-between">
            <span
              className={`text-sm font-medium ${
                lowStockItems.length > 0
                  ? 'text-red-700 dark:text-red-300'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {t.dashboard.lowStockCount}
            </span>
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                lowStockItems.length > 0
                  ? 'bg-red-100 dark:bg-red-900/50 text-red-600 dark:text-red-400'
                  : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {lowStockItems.length > 0 ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <CheckCircle2 className="w-5 h-5" />
              )}
            </div>
          </div>
          <p
            className={`mt-3 text-3xl font-bold ${
              lowStockItems.length > 0 ? 'text-red-600 dark:text-red-400' : ''
            }`}
          >
            {lowStockItems.length}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('history')}
          className="text-left rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-xs hover:border-blue-400 dark:hover:border-blue-600 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-slate-500 dark:text-slate-400">
              {t.dashboard.todayMovements}
            </span>
            <div className="w-9 h-9 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <Clock className="w-5 h-5" />
            </div>
          </div>
          <p className="mt-3 text-3xl font-bold">{todayTransfers.length}</p>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Low Stock Alerts */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h2 className="font-bold flex items-center gap-2 text-red-600 dark:text-red-400">
              <AlertTriangle className="w-5 h-5" />
              <span>{t.dashboard.lowStockAlerts}</span>
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('catalog')}
              className="text-xs font-semibold text-blue-600 dark:text-blue-400 inline-flex items-center gap-1 hover:underline"
            >
              <span>{t.nav.catalog}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-96 overflow-y-auto">
            {lowStockItems.length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">
                <CheckCircle2 className="w-8 h-8 mx-auto mb-2 text-emerald-500" />
                <p>{t.dashboard.noLowStock}</p>
              </div>
            ) : (
              lowStockItems.map((info) => (
                <div
                  key={info.item.id}
                  className="flex items-center gap-3 px-5 py-3.5 bg-red-50/40 dark:bg-red-950/15"
                >
                  {info.item.images[0] ? (
                    <img
                      src={info.item.images[0]}
                      alt={info.item.nombre}
                      className="w-11 h-11 rounded-lg object-cover border border-red-200 dark:border-red-900/50 shrink-0"
                    />
                  ) : (
                    <div className="w-11 h-11 rounded-lg bg-red-100 dark:bg-red-950/50 text-red-500 flex items-center justify-center shrink-0">
                      <Package className="w-5 h-5" />
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-sm truncate">
                      {info.item.codigo.trim() ? (
                        <span className="font-mono text-red-700 dark:text-red-400 mr-1.5">
                          #{info.item.codigo}
                        </span>
                      ) : null}
                      {info.item.nombre}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {t.catalog.minStock}: {getEffectiveMinStock(info.item.min_stock)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-red-600 text-white">
                      {formatQuantityLabel(
                        info.stock,
                        info.item.unit_mode,
                        info.item.units_per_bale,
                        t
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => setAdjustTarget(info.item)}
                      className="rounded-lg p-1.5 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/50 transition-colors"
                      title={t.catalog.adjustStockBtn}
                    >
                      <SlidersHorizontal className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Recent Movements Today */}
        <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h2 className="font-bold flex items-center gap-2">
              <Clock className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              <span>{t.dashboard.recentMovements}</span>
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('transfer')}
              className="text-xs font-semibold text-blue-600 dark:text-blue-400 inline-flex items-center gap-1 hover:underline"
            >
              <span>{t.nav.transfer}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-96 overflow-y-auto">
            {todayTransfers.length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">
                <p>{t.dashboard.noMovementsToday}</p>
              </div>
            ) : (
              todayTransfers.slice(0, 12).map((tr) => {
                const lines = linesByTransfer.get(tr.id) ?? [];
                const totalQty = lines.reduce((sum, l) => sum + l.quantity, 0);
                const isEntrada = tr.type === 'ENTRADA';
                return (
                  <div
                    key={tr.id}
                    className="flex items-center justify-between gap-3 px-5 py-3.5"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                          isEntrada
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400'
                            : 'bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {isEntrada ? (
                          <ArrowDownLeft className="w-5 h-5" />
                        ) : (
                          <ArrowUpRight className="w-5 h-5" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="font-semibold text-sm truncate">
                          {tr.person}
                          {tr.area ? (
                            <span className="ml-1.5 text-xs font-normal text-slate-500 dark:text-slate-400">
                              · {tr.area}
                            </span>
                          ) : null}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {formatDateTime(tr.timestamp, language)}
                        </p>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <p
                        className={`text-sm font-bold ${
                          isEntrada
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {isEntrada ? '+' : '-'}
                        {totalQty}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {lines.length} {t.transfer.totalCodes.toLowerCase()}
                      </p>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      <AdjustStockModal
        open={Boolean(adjustTarget)}
        item={adjustTarget}
        currentStock={adjustTarget ? (stockMap.get(adjustTarget.id)?.stock ?? 0) : 0}
        onClose={() => setAdjustTarget(null)}
      />

      {/* Backdrop for FAB mini-menu */}
      {exportMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/20 backdrop-blur-[1px]"
          onClick={() => setExportMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Floating Export Button (FAB) */}
      <div className="fixed bottom-20 right-4 lg:bottom-6 lg:right-6 z-40 flex flex-col items-end gap-2">
        {exportMenuOpen && (
          <div className="w-64 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl p-2 space-y-2">
            <p className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {t.dashboard.quickExport}
            </p>

            {/* Movimientos */}
            <div className="space-y-1">
              <button
                type="button"
                onClick={handleQuickExcel}
                className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition-colors"
              >
                <FileSpreadsheet className="w-4 h-4 shrink-0" />
                <span className="truncate">{t.common.exportExcel}</span>
              </button>
              <button
                type="button"
                onClick={handleQuickPdf}
                className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
              >
                <FileText className="w-4 h-4 shrink-0" />
                <span className="truncate">{t.common.exportPdf}</span>
              </button>
            </div>

            {/* Catálogo completo */}
            <div className="border-t border-slate-100 dark:border-slate-800 pt-2">
              <p className="px-2.5 pb-1 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                {t.catalog.exportCatalog}
              </p>
              <div className="grid grid-cols-2 gap-1.5 px-1">
                <button
                  type="button"
                  onClick={() => handleCatalogExport('xlsx')}
                  className="inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Excel</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleCatalogExport('pdf')}
                  className="inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-semibold text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-900/50"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>PDF</span>
                </button>
              </div>
            </div>

            {/* Solo stock bajo */}
            <div className="border-t border-slate-100 dark:border-slate-800 pt-2">
              <p className="px-2.5 pb-1 text-[11px] font-semibold text-red-600 dark:text-red-400">
                {t.catalog.exportLowStock}
              </p>
              <div className="grid grid-cols-2 gap-1.5 px-1">
                <button
                  type="button"
                  onClick={() => handleLowStockExport('xlsx')}
                  className="inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Excel</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleLowStockExport('pdf')}
                  className="inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-semibold text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-900/50"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>PDF</span>
                </button>
              </div>
            </div>

            {/* Backup .zip */}
            <div className="border-t border-slate-100 dark:border-slate-800 pt-1.5">
              <button
                type="button"
                disabled={exportingZip}
                onClick={handleQuickZip}
                className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 disabled:opacity-50 transition-colors"
              >
                <FolderArchive className="w-4 h-4 shrink-0" />
                <span className="truncate">{t.dashboard.exportBackupZip}</span>
              </button>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => setExportMenuOpen((open) => !open)}
          aria-label={t.dashboard.quickExport}
          title={t.dashboard.quickExport}
          className="w-12 h-12 rounded-full bg-blue-600 hover:bg-blue-700 active:scale-95 text-white shadow-lg flex items-center justify-center transition-all"
        >
          {exportMenuOpen ? (
            <X className="w-5 h-5" />
          ) : (
            <Download className="w-5 h-5" />
          )}
        </button>
      </div>
    </div>
  );
};
