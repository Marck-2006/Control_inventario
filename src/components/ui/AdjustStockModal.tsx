import React, { useEffect, useState, type FormEvent } from 'react';
import { ArrowDownLeft, ArrowUpRight, Calculator, X } from 'lucide-react';
import { createBaseFields, db } from '../../db/db';
import { syncService } from '../../services/SyncService';
import type { Item, Transfer, TransferItem, TransferType } from '../../types';
import { usePreferences } from '../../context/PreferencesContext';
import { formatQuantityLabel } from '../../utils/formatters';

interface AdjustStockModalProps {
  open: boolean;
  item: Item | null;
  currentStock: number;
  onClose: () => void;
}

type AdjustMode = 'quick' | 'exact';

export const AdjustStockModal: React.FC<AdjustStockModalProps> = ({
  open,
  item,
  currentStock,
  onClose,
}) => {
  const { t } = usePreferences();
  const [mode, setMode] = useState<AdjustMode>('quick');
  const [quickType, setQuickType] = useState<TransferType>('ENTRADA');
  const [quickQty, setQuickQty] = useState('1');
  const [exactQty, setExactQty] = useState('0');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && item) {
      setMode('quick');
      setQuickType('ENTRADA');
      setQuickQty('1');
      setExactQty(String(Math.max(0, currentStock)));
      setNote('');
      setSaving(false);
    }
  }, [open, item, currentStock]);

  if (!open || !item) return null;

  const exactNum = Number(exactQty);
  const isExactValid = exactQty.trim() !== '' && Number.isFinite(exactNum) && exactNum >= 0;
  const diff = isExactValid ? exactNum - currentStock : 0;

  const quickNum = Number(quickQty);
  const isQuickSalida = mode === 'quick' && quickType === 'SALIDA';
  const maxQuickSalida = Math.max(0, currentStock);
  const quickExceedsStock = isQuickSalida && quickNum > maxQuickSalida;
  const quickOutOfStock = isQuickSalida && maxQuickSalida <= 0;
  const isQuickValid =
    Number.isFinite(quickNum) &&
    quickNum > 0 &&
    (!isQuickSalida || (maxQuickSalida > 0 && quickNum <= maxQuickSalida));

  const canSubmit = mode === 'quick' ? isQuickValid : isExactValid && diff !== 0;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit || saving) return;

    setSaving(true);
    try {
      const now = Date.now();
      const moveType: TransferType =
        mode === 'quick' ? quickType : diff > 0 ? 'ENTRADA' : 'SALIDA';
      const moveQty = mode === 'quick' ? quickNum : Math.abs(diff);
      const defaultDetail =
        mode === 'quick' ? t.catalog.adjustQuickDetail : t.catalog.adjustExactDetail;

      const transfer: Transfer = {
        ...createBaseFields(),
        type: moveType,
        person: 'Ajuste de inventario',
        detail: note.trim() || defaultDetail,
        timestamp: now,
      };

      const line: TransferItem = {
        ...createBaseFields(),
        transfer_id: transfer.id,
        item_id: item.id,
        quantity: moveQty,
        unit_mode: item.unit_mode,
      };

      await db.transaction('rw', db.transfers, db.transfer_items, async () => {
        await db.transfers.add(transfer);
        await db.transfer_items.add(line);
      });

      syncService.notifyLocalChange();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const hasCode = item.codigo.trim().length > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 sm:p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="min-w-0 pr-2">
            <h2 className="text-lg font-bold flex items-center gap-2">
              <Calculator className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              <span>{t.catalog.adjustTitle}</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
              {hasCode && (
                <span className="font-mono font-bold text-blue-600 dark:text-blue-400 mr-1.5">
                  #{item.codigo}
                </span>
              )}
              {item.nombre}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* Current Stock Info */}
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 px-4 py-2.5 flex items-center justify-between text-sm">
            <span className="text-slate-500 dark:text-slate-400">
              {t.catalog.adjustCurrentLabel}
            </span>
            <span className="font-bold">
              {formatQuantityLabel(currentStock, item.unit_mode, item.units_per_bale, t)}
            </span>
          </div>

          {/* Mode Tabs */}
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setMode('quick')}
              className={`rounded-lg py-2 text-xs font-bold transition-colors ${
                mode === 'quick'
                  ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {t.catalog.adjustModeQuick}
            </button>
            <button
              type="button"
              onClick={() => setMode('exact')}
              className={`rounded-lg py-2 text-xs font-bold transition-colors ${
                mode === 'exact'
                  ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {t.catalog.adjustModeExact}
            </button>
          </div>

          {mode === 'quick' ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setQuickType('ENTRADA')}
                  className={`flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-bold border transition-colors ${
                    quickType === 'ENTRADA'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <ArrowDownLeft className="w-4 h-4" />
                  <span>{t.transfer.entrada}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setQuickType('SALIDA')}
                  className={`flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-bold border transition-colors ${
                    quickType === 'SALIDA'
                      ? 'bg-amber-500 text-white border-amber-500'
                      : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <ArrowUpRight className="w-4 h-4" />
                  <span>{t.transfer.salida}</span>
                </button>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold">
                    {t.transfer.quantity} ({item.unit_mode === 'FARDO' ? t.common.bales : t.common.units})
                  </label>
                  {isQuickSalida && (
                    <span
                      className={`text-xs font-semibold ${
                        maxQuickSalida <= 0
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {t.transfer.availableStock}: {maxQuickSalida}
                    </span>
                  )}
                </div>
                <input
                  type="number"
                  min="1"
                  max={isQuickSalida ? maxQuickSalida : undefined}
                  step="1"
                  autoFocus
                  value={quickQty}
                  onChange={(e) => setQuickQty(e.target.value)}
                  className={`w-full rounded-xl border bg-slate-50 dark:bg-slate-800 px-3 py-2.5 text-base font-bold text-center focus:outline-none focus:ring-2 ${
                    quickExceedsStock || quickOutOfStock
                      ? 'border-red-500 focus:ring-red-500'
                      : 'border-slate-300 dark:border-slate-700 focus:ring-blue-500'
                  }`}
                />
                {(quickOutOfStock || quickExceedsStock) && (
                  <p className="mt-1.5 text-xs font-medium text-red-600 dark:text-red-400">
                    {quickOutOfStock ? t.transfer.outOfStock : t.transfer.insufficientStock}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold mb-1">
                  {t.catalog.adjustExactLabel} ({item.unit_mode === 'FARDO' ? t.common.bales : t.common.units})
                </label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  autoFocus
                  value={exactQty}
                  onChange={(e) => setExactQty(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2.5 text-base font-bold text-center focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {isExactValid && (
                <div
                  className={`rounded-xl px-4 py-2.5 text-sm font-semibold flex items-center justify-between ${
                    diff === 0
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                      : diff > 0
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                      : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  <span>{t.catalog.adjustDiffLabel}</span>
                  <span>
                    {diff === 0
                      ? t.catalog.adjustNoChange
                      : `${diff > 0 ? `+${diff}` : diff} (${
                          diff > 0 ? t.transfer.entrada : t.transfer.salida
                        })`}
                  </span>
                </div>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold mb-1">
              {t.transfer.detail} ({t.common.optional})
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl px-4 py-2 text-sm font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {t.common.cancel}
            </button>
            <button
              type="submit"
              disabled={!canSubmit || saving}
              className="rounded-xl px-5 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40 transition-colors"
            >
              {saving ? t.common.loading : t.common.confirm}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
