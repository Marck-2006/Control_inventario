import React, { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Pencil,
  Trash2,
  FileSpreadsheet,
  FileText,
  X,
} from 'lucide-react';
import { db, getItemStockInfo, touchFields } from '../db/db';
import { syncService } from '../services/SyncService';
import type {
  Item,
  MovementFilter,
  Transfer,
  TransferItem,
  TransferType,
} from '../types';
import { usePreferences } from '../context/PreferencesContext';
import {
  buildSummaryReportData,
  exportReportToExcel,
  exportReportToPdf,
} from '../services/exportService';
import {
  endOfDay,
  formatDateTime,
  formatQuantityLabel,
  startOfDay,
} from '../utils/formatters';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';

interface HistoryPageProps {
  items: Item[];
  transfers: Transfer[];
  transferItems: TransferItem[];
}

export const HistoryPage: React.FC<HistoryPageProps> = ({
  items,
  transfers,
  transferItems,
}) => {
  const { t, language } = usePreferences();

  const [typeFilter, setTypeFilter] = useState<TransferType | 'ALL'>('ALL');
  const [personFilter, setPersonFilter] = useState('');
  const [itemFilter, setItemFilter] = useState('');
  const [startDateStr, setStartDateStr] = useState('');
  const [endDateStr, setEndDateStr] = useState('');

  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const [editingTransfer, setEditingTransfer] = useState<Transfer | null>(null);
  const [editPerson, setEditPerson] = useState('');
  const [editArea, setEditArea] = useState('');
  const [editDetail, setEditDetail] = useState('');
  const [editType, setEditType] = useState<TransferType>('SALIDA');

  const [editingLine, setEditingLine] = useState<TransferItem | null>(null);
  const [editingLineType, setEditingLineType] = useState<TransferType>('SALIDA');
  const [editingLineMax, setEditingLineMax] = useState<number | null>(null);
  const [editLineQty, setEditLineQty] = useState('1');
  const [editLineError, setEditLineError] = useState('');

  const [voidTarget, setVoidTarget] = useState<
    { kind: 'transfer'; data: Transfer } | { kind: 'line'; data: TransferItem } | null
  >(null);

  const itemMap = useMemo(() => {
    const map = new Map<string, Item>();
    items.forEach((i) => map.set(i.id, i));
    return map;
  }, [items]);

  const knownPeople = useMemo(() => {
    const set = new Set<string>();
    transfers.forEach((tr) => {
      if (!tr.is_deleted && tr.person.trim()) set.add(tr.person.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [transfers]);

  const activeFilter: MovementFilter = useMemo(() => {
    const startDate = startDateStr ? startOfDay(new Date(`${startDateStr}T00:00:00`)) : null;
    const endDate = endDateStr ? endOfDay(new Date(`${endDateStr}T00:00:00`)) : null;
    return {
      type: typeFilter,
      person: personFilter || undefined,
      itemId: itemFilter || undefined,
      startDate,
      endDate,
    };
  }, [typeFilter, personFilter, itemFilter, startDateStr, endDateStr]);

  const groupedTransfers = useMemo(() => {
    const linesByTransfer = new Map<string, TransferItem[]>();
    for (const line of transferItems) {
      if (line.is_deleted) continue;
      const item = itemMap.get(line.item_id);
      if (!item || item.is_deleted) continue;
      if (activeFilter.itemId && line.item_id !== activeFilter.itemId) continue;
      const arr = linesByTransfer.get(line.transfer_id) ?? [];
      arr.push(line);
      linesByTransfer.set(line.transfer_id, arr);
    }

    return transfers
      .filter((tr) => {
        if (tr.is_deleted) return false;
        if (activeFilter.type && activeFilter.type !== 'ALL' && tr.type !== activeFilter.type)
          return false;
        if (activeFilter.startDate && tr.timestamp < activeFilter.startDate) return false;
        if (activeFilter.endDate && tr.timestamp > activeFilter.endDate) return false;
        if (
          activeFilter.person &&
          tr.person.trim().toLowerCase() !== activeFilter.person.trim().toLowerCase()
        )
          return false;
        const lines = linesByTransfer.get(tr.id) ?? [];
        if (activeFilter.itemId && lines.length === 0) return false;
        return lines.length > 0;
      })
      .sort((a, b) => b.timestamp - a.timestamp)
      .map((tr) => ({
        transfer: tr,
        lines: linesByTransfer.get(tr.id) ?? [],
      }));
  }, [transfers, transferItems, activeFilter]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openEditTransfer = (tr: Transfer) => {
    setEditingTransfer(tr);
    setEditType(tr.type);
    setEditPerson(tr.person);
    setEditArea(tr.area ?? '');
    setEditDetail(tr.detail ?? '');
  };

  const saveEditTransfer = async () => {
    if (!editingTransfer || !editPerson.trim()) return;
    await db.transfers.update(editingTransfer.id, {
      type: editType,
      person: editPerson.trim(),
      area: editArea.trim() || undefined,
      detail: editDetail.trim() || undefined,
      ...touchFields(),
    });
    syncService.notifyLocalChange();
    setEditingTransfer(null);
  };

  const openEditLine = async (line: TransferItem, transferType: TransferType) => {
    setEditingLine(line);
    setEditingLineType(transferType);
    setEditLineQty(String(line.quantity));
    setEditLineError('');
    if (transferType === 'SALIDA') {
      const info = await getItemStockInfo(line.item_id);
      setEditingLineMax(Math.max(0, (info?.stock ?? 0) + line.quantity));
    } else {
      setEditingLineMax(null);
    }
  };

  const saveEditLine = async () => {
    if (!editingLine) return;
    const qty = Number(editLineQty);
    if (!Number.isFinite(qty) || qty <= 0) return;

    if (editingLineType === 'SALIDA') {
      const info = await getItemStockInfo(editingLine.item_id);
      const maxAllowed = Math.max(0, (info?.stock ?? 0) + editingLine.quantity);
      setEditingLineMax(maxAllowed);
      if (qty > maxAllowed) {
        setEditLineError(`${t.transfer.insufficientStock} (${t.transfer.availableStock}: ${maxAllowed})`);
        return;
      }
    }

    await db.transfer_items.update(editingLine.id, {
      quantity: qty,
      ...touchFields(),
    });
    syncService.notifyLocalChange();
    setEditingLine(null);
    setEditLineError('');
  };

  const confirmVoid = async () => {
    if (!voidTarget) return;
    const now = touchFields();
    if (voidTarget.kind === 'transfer') {
      await db.transaction('rw', db.transfers, db.transfer_items, async () => {
        await db.transfers.update(voidTarget.data.id, { is_deleted: true, ...now });
        const related = await db.transfer_items
          .where('transfer_id')
          .equals(voidTarget.data.id)
          .toArray();
        for (const r of related) {
          await db.transfer_items.update(r.id, { is_deleted: true, ...now });
        }
      });
    } else {
      await db.transfer_items.update(voidTarget.data.id, { is_deleted: true, ...now });
    }
    syncService.notifyLocalChange();
    setVoidTarget(null);
  };

  const handleExportExcel = () => {
    const report = buildSummaryReportData(transfers, transferItems, items, activeFilter);
    exportReportToExcel(report, language, t);
  };

  const handleExportPdf = () => {
    const report = buildSummaryReportData(transfers, transferItems, items, activeFilter);
    exportReportToPdf(report, language, t);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">{t.history.title}</h1>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold px-3.5 py-2 transition-colors"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>{t.common.exportExcel}</span>
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold px-3.5 py-2 transition-colors"
          >
            <FileText className="w-4 h-4" />
            <span>{t.common.exportPdf}</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as TransferType | 'ALL')}
          className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
        >
          <option value="ALL">
            {t.history.filterType}: {t.common.all}
          </option>
          <option value="ENTRADA">{t.transfer.entrada}</option>
          <option value="SALIDA">{t.transfer.salida}</option>
        </select>

        <select
          value={personFilter}
          onChange={(e) => setPersonFilter(e.target.value)}
          className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
        >
          <option value="">{t.summary.allPeople}</option>
          {knownPeople.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>

        <select
          value={itemFilter}
          onChange={(e) => setItemFilter(e.target.value)}
          className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
        >
          <option value="">
            {t.history.filterProduct}: {t.common.all}
          </option>
          {items
            .filter((i) => !i.is_deleted)
            .sort((a, b) => a.codigo.localeCompare(b.codigo, undefined, { numeric: true }))
            .map((i) => (
              <option key={i.id} value={i.id}>
                {i.codigo.trim() ? `#${i.codigo} — ` : ''}
                {i.nombre}
              </option>
            ))}
        </select>

        <input
          type="date"
          value={startDateStr}
          onChange={(e) => setStartDateStr(e.target.value)}
          aria-label={t.common.from}
          className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
        />

        <input
          type="date"
          value={endDateStr}
          onChange={(e) => setEndDateStr(e.target.value)}
          aria-label={t.common.to}
          className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
        />
      </div>

      {/* Grouped Transfers */}
      {groupedTransfers.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-10 text-center text-sm text-slate-500 dark:text-slate-400">
          {t.common.noData}
        </div>
      ) : (
        <div className="space-y-3">
          {groupedTransfers.map(({ transfer, lines }) => {
            const expanded = expandedIds.has(transfer.id);
            const isEntrada = transfer.type === 'ENTRADA';
            const totalQty = lines.reduce((sum, l) => sum + l.quantity, 0);

            return (
              <div
                key={transfer.id}
                className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5">
                  <button
                    type="button"
                    onClick={() => toggleExpand(transfer.id)}
                    className="flex items-center gap-3 text-left flex-1 min-w-0"
                  >
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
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
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-sm">{transfer.person}</span>
                        {transfer.area && (
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] font-medium">
                            {transfer.area}
                          </span>
                        )}
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                            isEntrada
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                              : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {isEntrada ? t.transfer.entrada : t.transfer.salida}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {formatDateTime(transfer.timestamp, language)} · {lines.length}{' '}
                        {t.transfer.totalCodes.toLowerCase()}
                        {transfer.detail ? ` · ${transfer.detail}` : ''}
                      </p>
                    </div>
                  </button>

                  <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                    <span className="font-bold text-base mr-2">
                      {isEntrada ? '+' : '-'}
                      {totalQty}
                    </span>
                    <button
                      type="button"
                      onClick={() => openEditTransfer(transfer)}
                      className="rounded-lg p-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                      title={t.history.editTransfer}
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setVoidTarget({ kind: 'transfer', data: transfer })}
                      className="rounded-lg p-2 border border-red-200 dark:border-red-900/50 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                      title={t.history.voidTransfer}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleExpand(transfer.id)}
                      className="rounded-lg p-2 hover:bg-slate-100 dark:hover:bg-slate-800"
                      aria-label={expanded ? t.history.collapseDetails : t.history.expandDetails}
                    >
                      {expanded ? (
                        <ChevronUp className="w-4 h-4" />
                      ) : (
                        <ChevronDown className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 divide-y divide-slate-200/70 dark:divide-slate-800">
                    {lines.map((line) => {
                      const item = itemMap.get(line.item_id);
                      return (
                        <div
                          key={line.id}
                          className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm"
                        >
                          <div className="min-w-0">
                            {item?.codigo.trim() ? (
                              <span className="font-mono font-bold text-blue-600 dark:text-blue-400 mr-2">
                                #{item.codigo}
                              </span>
                            ) : (
                              <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700 text-slate-500 dark:text-slate-300 mr-2">
                                {t.catalog.noCode}
                              </span>
                            )}
                            <span className="font-medium">{item?.nombre ?? '-'}</span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="font-semibold">
                              {formatQuantityLabel(
                                line.quantity,
                                line.unit_mode,
                                item?.units_per_bale,
                                t
                              )}
                            </span>
                            <button
                              type="button"
                              onClick={() => openEditLine(line, transfer.type)}
                              className="rounded p-1.5 hover:bg-slate-200 dark:hover:bg-slate-700"
                              title={t.history.editLine}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setVoidTarget({ kind: 'line', data: line })}
                              className="rounded p-1.5 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-950/40"
                              title={t.history.voidLine}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Edit Transfer Modal */}
      {editingTransfer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-lg">{t.history.editTransfer}</h3>
              <button
                type="button"
                onClick={() => setEditingTransfer(null)}
                className="rounded-lg p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(['ENTRADA', 'SALIDA'] as TransferType[]).map((tp) => (
                <button
                  key={tp}
                  type="button"
                  onClick={() => setEditType(tp)}
                  className={`rounded-xl py-2 text-xs font-bold border ${
                    editType === tp
                      ? tp === 'ENTRADA'
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-amber-500 text-white border-amber-500'
                      : 'border-slate-300 dark:border-slate-700'
                  }`}
                >
                  {tp === 'ENTRADA' ? t.transfer.entrada : t.transfer.salida}
                </button>
              ))}
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">{t.transfer.person}</label>
              <input
                type="text"
                value={editPerson}
                onChange={(e) => setEditPerson(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">{t.transfer.area}</label>
              <input
                type="text"
                value={editArea}
                onChange={(e) => setEditArea(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">{t.transfer.detail}</label>
              <input
                type="text"
                value={editDetail}
                onChange={(e) => setEditDetail(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingTransfer(null)}
                className="rounded-xl px-4 py-2 text-sm border border-slate-300 dark:border-slate-700"
              >
                {t.common.cancel}
              </button>
              <button
                type="button"
                onClick={saveEditTransfer}
                className="rounded-xl px-4 py-2 text-sm font-semibold bg-blue-600 text-white"
              >
                {t.common.save}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Line Modal */}
      {editingLine && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-xs rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <h3 className="font-bold text-lg">{t.history.editLine}</h3>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-semibold">{t.transfer.quantity}</label>
                {editingLineType === 'SALIDA' && editingLineMax !== null && (
                  <span className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                    {t.transfer.availableStock}: {editingLineMax}
                  </span>
                )}
              </div>
              <input
                type="number"
                min="1"
                max={editingLineType === 'SALIDA' && editingLineMax !== null ? editingLineMax : undefined}
                step="1"
                value={editLineQty}
                onChange={(e) => {
                  setEditLineQty(e.target.value);
                  setEditLineError('');
                }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm font-bold text-center"
              />
              {editLineError && (
                <p className="mt-1.5 text-xs font-medium text-red-600 dark:text-red-400">
                  {editLineError}
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingLine(null)}
                className="rounded-xl px-4 py-2 text-sm border border-slate-300 dark:border-slate-700"
              >
                {t.common.cancel}
              </button>
              <button
                type="button"
                onClick={saveEditLine}
                className="rounded-xl px-4 py-2 text-sm font-semibold bg-blue-600 text-white"
              >
                {t.common.save}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(voidTarget)}
        title={
          voidTarget?.kind === 'transfer'
            ? t.history.voidTransfer
            : t.history.voidLine
        }
        body={t.history.voidConfirm}
        confirmLabel={t.common.confirmDelete}
        cancelLabel={t.common.cancel}
        onConfirm={confirmVoid}
        onCancel={() => setVoidTarget(null)}
      />
    </div>
  );
};
