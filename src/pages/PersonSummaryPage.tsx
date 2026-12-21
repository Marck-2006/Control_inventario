import React, { useMemo, useState } from 'react';
import { FileSpreadsheet, FileText, Users } from 'lucide-react';
import type { Item, MovementFilter, Transfer, TransferItem, TransferType } from '../types';
import { usePreferences } from '../context/PreferencesContext';
import {
  buildSummaryReportData,
  exportReportToExcel,
  exportReportToPdf,
} from '../services/exportService';
import { endOfDay, startOfDay } from '../utils/formatters';

interface PersonSummaryPageProps {
  items: Item[];
  transfers: Transfer[];
  transferItems: TransferItem[];
}

type DatePreset = 'today' | 'week' | 'month' | 'custom';

export const PersonSummaryPage: React.FC<PersonSummaryPageProps> = ({
  items,
  transfers,
  transferItems,
}) => {
  const { t, language } = usePreferences();

  const [person, setPerson] = useState('');
  const [type, setType] = useState<TransferType>('SALIDA');
  const [preset, setPreset] = useState<DatePreset>('today');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');

  const knownPeople = useMemo(() => {
    const set = new Set<string>();
    transfers.forEach((tr) => {
      if (!tr.is_deleted && tr.person.trim()) set.add(tr.person.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [transfers]);

  const activeFilter: MovementFilter = useMemo(() => {
    const now = new Date();
    let startDate: number | null = null;
    let endDate: number | null = null;

    if (preset === 'today') {
      startDate = startOfDay(now);
      endDate = endOfDay(now);
    } else if (preset === 'week') {
      const start = new Date(now);
      const day = start.getDay();
      const diff = day === 0 ? 6 : day - 1;
      start.setDate(start.getDate() - diff);
      startDate = startOfDay(start);
      endDate = endOfDay(now);
    } else if (preset === 'month') {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      startDate = startOfDay(start);
      endDate = endOfDay(now);
    } else {
      startDate = customStart ? startOfDay(new Date(`${customStart}T00:00:00`)) : null;
      endDate = customEnd ? endOfDay(new Date(`${customEnd}T00:00:00`)) : null;
    }

    return {
      person: person || undefined,
      type,
      startDate,
      endDate,
    };
  }, [person, type, preset, customStart, customEnd]);

  const report = useMemo(
    () => buildSummaryReportData(transfers, transferItems, items, activeFilter),
    [transfers, transferItems, items, activeFilter]
  );

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Users className="w-6 h-6 text-blue-600 dark:text-blue-400" />
            <span>{t.summary.title}</span>
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => exportReportToExcel(report, language, t)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold px-3.5 py-2 transition-colors"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>{t.common.exportExcel}</span>
          </button>
          <button
            type="button"
            onClick={() => exportReportToPdf(report, language, t)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold px-3.5 py-2 transition-colors"
          >
            <FileText className="w-4 h-4" />
            <span>{t.common.exportPdf}</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold mb-1">{t.history.filterPerson}</label>
            <select
              value={person}
              onChange={(e) => setPerson(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
            >
              <option value="">{t.summary.allPeople}</option>
              {knownPeople.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1">{t.history.filterType}</label>
            <div className="grid grid-cols-2 gap-2">
              {(['SALIDA', 'ENTRADA'] as TransferType[]).map((tp) => (
                <button
                  key={tp}
                  type="button"
                  onClick={() => setType(tp)}
                  className={`rounded-xl py-2 text-xs font-bold border transition-colors ${
                    type === tp
                      ? tp === 'SALIDA'
                        ? 'bg-amber-500 text-white border-amber-500'
                        : 'bg-emerald-600 text-white border-emerald-600'
                      : 'border-slate-300 dark:border-slate-700'
                  }`}
                >
                  {tp === 'SALIDA' ? t.transfer.salida : t.transfer.entrada}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {(
            [
              { id: 'today', label: t.common.today },
              { id: 'week', label: t.common.week },
              { id: 'month', label: t.common.month },
              { id: 'custom', label: t.common.customRange },
            ] as { id: DatePreset; label: string }[]
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPreset(p.id)}
              className={`rounded-xl px-3.5 py-1.5 text-xs font-semibold border transition-colors ${
                preset === p.id
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {preset === 'custom' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <input
              type="date"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              aria-label={t.common.from}
              className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
            />
            <input
              type="date"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              aria-label={t.common.to}
              className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
            />
          </div>
        )}
      </div>

      {/* Table 1: Breakdown by Code */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="font-bold text-base">{t.summary.breakdownByCode}</h2>
        </div>

        {report.rows.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t.common.noData}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-xs uppercase text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-5 py-3">{t.catalog.codigo}</th>
                  <th className="px-5 py-3">{t.catalog.nombre}</th>
                  <th className="px-5 py-3">{t.catalog.unitMode}</th>
                  <th className="px-5 py-3 text-right">{t.summary.quantityAccumulated}</th>
                  <th className="px-5 py-3 text-right">{t.summary.equivalentUnits}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {report.rows.map((row) => (
                  <tr key={row.item_id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td className="px-5 py-3">
                      {row.codigo.trim() ? (
                        <span className="font-mono font-bold text-blue-600 dark:text-blue-400">
                          #{row.codigo}
                        </span>
                      ) : (
                        <span className="text-xs px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                          {t.catalog.noCode}
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3 font-medium">{row.nombre}</td>
                    <td className="px-5 py-3">
                      <span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-slate-100 dark:bg-slate-800">
                        {row.unit_mode === 'FARDO' ? t.catalog.modeFardo : t.catalog.modeUnidad}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-right font-bold">{row.total_quantity}</td>
                    <td className="px-5 py-3 text-right text-slate-600 dark:text-slate-400">
                      {row.total_equivalent_units !== null ? row.total_equivalent_units : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Grand Total Card */}
      <section className="rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white p-5 shadow-md">
        <h2 className="text-sm font-semibold uppercase tracking-wide opacity-85 mb-3">
          {t.summary.grandTotal}
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <div className="rounded-xl bg-white/10 p-3">
            <p className="text-xs opacity-80">{t.transfer.totalCodes}</p>
            <p className="text-2xl font-bold mt-1">{report.totals.totalCodes}</p>
          </div>
          <div className="rounded-xl bg-white/10 p-3">
            <p className="text-xs opacity-80">{t.summary.subtotalUnits}</p>
            <p className="text-2xl font-bold mt-1">{report.totals.subtotalUnits}</p>
          </div>
          <div className="rounded-xl bg-white/10 p-3">
            <p className="text-xs opacity-80">{t.summary.subtotalBales}</p>
            <p className="text-2xl font-bold mt-1">{report.totals.totalBales}</p>
          </div>
          <div className="rounded-xl bg-white/10 p-3">
            <p className="text-xs opacity-80">{t.summary.subtotalBalesNoConv}</p>
            <p className="text-2xl font-bold mt-1">{report.totals.subtotalBalesNoConv}</p>
          </div>
          <div className="rounded-xl bg-white/20 p-3 col-span-2 sm:col-span-1">
            <p className="text-xs opacity-90">{t.summary.totalEquivalentUnits}</p>
            <p className="text-2xl font-bold mt-1">{report.totals.totalEquivalentUnits}</p>
          </div>
        </div>
      </section>
    </div>
  );
};
