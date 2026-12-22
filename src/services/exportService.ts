import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { getEffectiveMinStock } from '../db/db';
import type {
  Item,
  ItemStockInfo,
  Language,
  MovementFilter,
  SummaryByCodeRow,
  SummaryTotals,
  Transfer,
  TransferItem,
} from '../types';
import type { TranslationDict } from '../i18n/es';
import {
  formatDateOnly,
  formatDateTime,
  formatFileDateStamp,
  sanitizeFilename,
} from '../utils/formatters';

export interface EnrichedMovementLine {
  transfer: Transfer;
  line: TransferItem;
  item: Item;
}

export interface SummaryReportData {
  filter: MovementFilter;
  lines: EnrichedMovementLine[];
  rows: SummaryByCodeRow[];
  totals: SummaryTotals;
}

/**
 * Filtra los movimientos y sus líneas activas según los filtros activos
 * (rango de fechas, tipo, persona, producto o búsqueda).
 */
export function filterMovementLines(
  transfers: Transfer[],
  transferItems: TransferItem[],
  items: Item[],
  filter: MovementFilter
): EnrichedMovementLine[] {
  const itemMap = new Map<string, Item>();
  for (const item of items) {
    itemMap.set(item.id, item);
  }

  const transferMap = new Map<string, Transfer>();
  for (const t of transfers) {
    if (t.is_deleted) continue;

    if (filter.type && filter.type !== 'ALL' && t.type !== filter.type) continue;
    if (filter.startDate && t.timestamp < filter.startDate) continue;
    if (filter.endDate && t.timestamp > filter.endDate) continue;
    if (filter.person && filter.person.trim()) {
      const target = filter.person.trim().toLowerCase();
      if (t.person.trim().toLowerCase() !== target) continue;
    }

    transferMap.set(t.id, t);
  }

  const searchLower = filter.search?.trim().toLowerCase() ?? '';
  const result: EnrichedMovementLine[] = [];

  for (const line of transferItems) {
    if (line.is_deleted) continue;
    const transfer = transferMap.get(line.transfer_id);
    if (!transfer) continue;

    if (filter.itemId && line.item_id !== filter.itemId) continue;

    const item = itemMap.get(line.item_id);
    if (!item || item.is_deleted) continue;

    if (searchLower) {
      const matchesCode = item.codigo.toLowerCase().includes(searchLower);
      const matchesName = item.nombre.toLowerCase().includes(searchLower);
      const matchesPerson = transfer.person.toLowerCase().includes(searchLower);
      if (!matchesCode && !matchesName && !matchesPerson) continue;
    }

    result.push({ transfer, line, item });
  }

  result.sort((a, b) => b.transfer.timestamp - a.transfer.timestamp);
  return result;
}

/**
 * Agrupa las líneas filtradas por código de producto y calcula la Sumatoria Total
 * separando subtotales de unidades y fardos (incluyendo fardos sin units_per_bale).
 */
export function buildSummaryReportData(
  transfers: Transfer[],
  transferItems: TransferItem[],
  items: Item[],
  filter: MovementFilter
): SummaryReportData {
  const lines = filterMovementLines(transfers, transferItems, items, filter);
  const grouped = new Map<string, SummaryByCodeRow>();

  for (const { line, item } of lines) {
    const existing = grouped.get(item.id);
    const hasConv =
      line.unit_mode === 'FARDO' &&
      item.units_per_bale !== null &&
      item.units_per_bale > 0;
    const equivUnits = hasConv
      ? line.quantity * (item.units_per_bale as number)
      : line.unit_mode === 'UNIDAD'
      ? line.quantity
      : null;

    if (existing) {
      existing.total_quantity += line.quantity;
      if (existing.total_equivalent_units !== null && equivUnits !== null) {
        existing.total_equivalent_units += equivUnits;
      } else if (equivUnits !== null) {
        existing.total_equivalent_units = equivUnits;
      }
    } else {
      grouped.set(item.id, {
        item_id: item.id,
        codigo: item.codigo,
        nombre: item.nombre,
        unit_mode: line.unit_mode,
        units_per_bale: item.units_per_bale,
        total_quantity: line.quantity,
        total_equivalent_units: equivUnits,
      });
    }
  }

  const rows = Array.from(grouped.values()).sort((a, b) =>
    a.codigo.localeCompare(b.codigo, undefined, { numeric: true })
  );

  const totals: SummaryTotals = {
    totalCodes: rows.length,
    subtotalUnits: 0,
    subtotalBalesWithConv: 0,
    subtotalBalesNoConv: 0,
    totalBales: 0,
    totalEquivalentUnits: 0,
  };

  for (const row of rows) {
    if (row.unit_mode === 'UNIDAD') {
      totals.subtotalUnits += row.total_quantity;
      totals.totalEquivalentUnits += row.total_quantity;
    } else {
      totals.totalBales += row.total_quantity;
      if (row.units_per_bale !== null && row.units_per_bale > 0) {
        totals.subtotalBalesWithConv += row.total_quantity;
        totals.totalEquivalentUnits += row.total_quantity * row.units_per_bale;
      } else {
        totals.subtotalBalesNoConv += row.total_quantity;
      }
    }
  }

  return { filter, lines, rows, totals };
}

function buildPeriodLabel(filter: MovementFilter, lang: Language, t: TranslationDict): string {
  if (filter.startDate && filter.endDate) {
    return `${formatDateOnly(filter.startDate, lang)} - ${formatDateOnly(filter.endDate, lang)}`;
  }
  if (filter.startDate) {
    return `${t.common.from}: ${formatDateOnly(filter.startDate, lang)}`;
  }
  if (filter.endDate) {
    return `${t.common.to}: ${formatDateOnly(filter.endDate, lang)}`;
  }
  return t.common.all;
}

function buildTypeLabel(filter: MovementFilter, t: TranslationDict): string {
  if (filter.type === 'ENTRADA') return t.transfer.entrada;
  if (filter.type === 'SALIDA') return t.transfer.salida;
  return t.common.all;
}

function buildExportFilename(
  filter: MovementFilter,
  ext: 'xlsx' | 'pdf'
): string {
  const parts = ['BodegaApp'];
  if (filter.type && filter.type !== 'ALL') parts.push(filter.type);
  if (filter.person && filter.person.trim()) parts.push(sanitizeFilename(filter.person));
  parts.push(formatFileDateStamp());
  return `${parts.join('_')}.${ext}`;
}

/**
 * Exporta el reporte filtrado (Resumen por código + Sumatoria total + Detalle) a Excel (.xlsx).
 * Respeta el idioma seleccionado (es / zh).
 */
export function exportReportToExcel(
  report: SummaryReportData,
  lang: Language,
  t: TranslationDict
): string {
  const wb = XLSX.utils.book_new();
  const periodLabel = buildPeriodLabel(report.filter, lang, t);
  const typeLabel = buildTypeLabel(report.filter, t);
  const personLabel = report.filter.person?.trim() || t.summary.allPeople;

  // --- Hoja 1: Resumen por Código + Sumatoria Total ---
  const summarySheetData: (string | number)[][] = [
    [t.summary.reportTitle],
    [t.history.filterType, typeLabel],
    [t.history.filterPerson, personLabel],
    [t.common.period, periodLabel],
    [t.common.generatedAt, formatDateTime(Date.now(), lang)],
    [],
    [
      t.catalog.codigo,
      t.catalog.nombre,
      t.catalog.unitMode,
      t.summary.quantityAccumulated,
      t.summary.equivalentUnits,
    ],
    ...report.rows.map((row) => [
      row.codigo.trim() || t.catalog.noCode,
      row.nombre,
      row.unit_mode === 'FARDO' ? t.catalog.modeFardo : t.catalog.modeUnidad,
      row.total_quantity,
      row.total_equivalent_units ?? '-',
    ]),
    [],
    [t.summary.grandTotal],
    [t.transfer.totalCodes, report.totals.totalCodes],
    [t.summary.subtotalUnits, report.totals.subtotalUnits],
    [t.summary.subtotalBales, report.totals.totalBales],
    [t.summary.subtotalBalesNoConv, report.totals.subtotalBalesNoConv],
    [t.summary.totalEquivalentUnits, report.totals.totalEquivalentUnits],
  ];

  const wsSummary = XLSX.utils.aoa_to_sheet(summarySheetData);
  wsSummary['!cols'] = [
    { wch: 18 },
    { wch: 30 },
    { wch: 16 },
    { wch: 20 },
    { wch: 22 },
  ];
  XLSX.utils.book_append_sheet(wb, wsSummary, t.summary.summarySheet.slice(0, 31));

  // --- Hoja 2: Detalle exacto de Movimientos ---
  const detailSheetData: (string | number)[][] = [
    [
      t.common.date,
      t.history.filterType,
      t.history.filterPerson,
      t.transfer.area,
      t.catalog.codigo,
      t.catalog.nombre,
      t.transfer.quantity,
      t.catalog.unitMode,
      t.common.notes,
    ],
    ...report.lines.map(({ transfer, line, item }) => [
      formatDateTime(transfer.timestamp, lang),
      transfer.type === 'ENTRADA' ? t.transfer.entrada : t.transfer.salida,
      transfer.person,
      transfer.area ?? '',
      item.codigo.trim() || t.catalog.noCode,
      item.nombre,
      line.quantity,
      line.unit_mode === 'FARDO' ? t.catalog.modeFardo : t.catalog.modeUnidad,
      transfer.detail ?? '',
    ]),
  ];

  const wsDetail = XLSX.utils.aoa_to_sheet(detailSheetData);
  wsDetail['!cols'] = [
    { wch: 18 },
    { wch: 14 },
    { wch: 18 },
    { wch: 14 },
    { wch: 16 },
    { wch: 28 },
    { wch: 12 },
    { wch: 14 },
    { wch: 24 },
  ];
  XLSX.utils.book_append_sheet(wb, wsDetail, t.summary.detailSheet.slice(0, 31));

  const filename = buildExportFilename(report.filter, 'xlsx');
  XLSX.writeFile(wb, filename);
  return filename;
}

/**
 * Exporta el reporte filtrado (Resumen por código + Sumatoria total + Detalle) a PDF.
 * Respeta el idioma seleccionado (es / zh).
 *
 * Nota: Las fuentes estándar de jsPDF no incluyen glifos CJK nativos. Para renderizado
 * completo de caracteres chinos en PDF se puede registrar posteriormente una fuente
 * TTF (ej. NotoSansSC) vía `doc.addFileToVFS` + `doc.addFont`.
 */
export function exportReportToPdf(
  report: SummaryReportData,
  lang: Language,
  t: TranslationDict
): string {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const periodLabel = buildPeriodLabel(report.filter, lang, t);
  const typeLabel = buildTypeLabel(report.filter, t);
  const personLabel = report.filter.person?.trim() || t.summary.allPeople;

  // Encabezado
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text(`${t.appName} — ${t.summary.reportTitle}`, 14, 18);

  doc.setFontSize(9.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`${t.history.filterType}: ${typeLabel}`, 14, 26);
  doc.text(`${t.history.filterPerson}: ${personLabel}`, 14, 31);
  doc.text(`${t.common.period}: ${periodLabel}`, 14, 36);
  doc.text(`${t.common.generatedAt}: ${formatDateTime(Date.now(), lang)}`, 14, 41);

  // Tabla 1: Resumen acumulado por código
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(t.summary.breakdownByCode, 14, 50);

  autoTable(doc, {
    startY: 53,
    head: [
      [
        t.catalog.codigo,
        t.catalog.nombre,
        t.catalog.unitMode,
        t.summary.quantityAccumulated,
        t.summary.equivalentUnits,
      ],
    ],
    body: report.rows.map((row) => [
      row.codigo.trim() || t.catalog.noCode,
      row.nombre,
      row.unit_mode === 'FARDO' ? t.catalog.modeFardo : t.catalog.modeUnidad,
      String(row.total_quantity),
      row.total_equivalent_units !== null ? String(row.total_equivalent_units) : '-',
    ]),
    styles: { fontSize: 9, cellPadding: 2.5 },
    headStyles: { fillColor: [15, 23, 42], textColor: 255 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  // Sumatoria Total
  const afterSummaryY =
    ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 60) + 8;

  autoTable(doc, {
    startY: afterSummaryY,
    head: [[t.summary.grandTotal, t.common.total]],
    body: [
      [t.transfer.totalCodes, String(report.totals.totalCodes)],
      [t.summary.subtotalUnits, String(report.totals.subtotalUnits)],
      [t.summary.subtotalBales, String(report.totals.totalBales)],
      [t.summary.subtotalBalesNoConv, String(report.totals.subtotalBalesNoConv)],
      [t.summary.totalEquivalentUnits, String(report.totals.totalEquivalentUnits)],
    ],
    styles: { fontSize: 9.5, cellPadding: 2.5, fontStyle: 'bold' },
    headStyles: { fillColor: [30, 64, 175], textColor: 255 },
    columnStyles: { 1: { halign: 'right' } },
    tableWidth: 110,
  });

  // Tabla 2: Detalle de movimientos (si hay líneas)
  if (report.lines.length > 0) {
    const afterTotalsY =
      ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ??
        afterSummaryY + 35) + 10;

    if (afterTotalsY < 260) {
      doc.setFontSize(11);
      doc.setTextColor(15, 23, 42);
      doc.text(t.summary.detailSheet, 14, afterTotalsY);
    }

    autoTable(doc, {
      startY: afterTotalsY < 260 ? afterTotalsY + 3 : 20,
      head: [
        [
          t.common.date,
          t.history.filterType,
          t.history.filterPerson,
          t.transfer.area,
          t.catalog.codigo,
          t.catalog.nombre,
          t.transfer.quantity,
        ],
      ],
      body: report.lines.map(({ transfer, line, item }) => [
        formatDateTime(transfer.timestamp, lang),
        transfer.type === 'ENTRADA' ? t.transfer.entrada : t.transfer.salida,
        transfer.person,
        transfer.area ?? '-',
        item.codigo.trim() || t.catalog.noCode,
        item.nombre,
        `${line.quantity} ${line.unit_mode === 'FARDO' ? t.common.bales : t.common.units}`,
      ]),
      styles: { fontSize: 8, cellPadding: 2 },
      headStyles: { fillColor: [51, 65, 85], textColor: 255 },
      alternateRowStyles: { fillColor: [248, 250, 252] },
    });
  }

  const filename = buildExportFilename(report.filter, 'pdf');
  doc.save(filename);
  return filename;
}

function sortCatalogStockEntries(entries: ItemStockInfo[]): ItemStockInfo[] {
  return [...entries].sort((a, b) => {
    const ac = a.item.codigo.trim();
    const bc = b.item.codigo.trim();
    if (ac && bc) return ac.localeCompare(bc, undefined, { numeric: true });
    if (ac) return -1;
    if (bc) return 1;
    return a.item.nombre.localeCompare(b.item.nombre);
  });
}

function sortLowStockEntries(entries: ItemStockInfo[]): ItemStockInfo[] {
  return [...entries].sort((a, b) => {
    const missingA = Math.max(0, getEffectiveMinStock(a.item.min_stock) - a.stock);
    const missingB = Math.max(0, getEffectiveMinStock(b.item.min_stock) - b.stock);
    if (missingB !== missingA) return missingB - missingA;
    if (a.stock !== b.stock) return a.stock - b.stock;
    return a.item.nombre.localeCompare(b.item.nombre);
  });
}

/**
 * 1) Exporta el Catálogo completo de ítems activos a Excel (.xlsx).
 */
export function exportCatalogToExcel(
  items: Item[],
  stockMap: Map<string, ItemStockInfo>,
  lang: Language,
  t: TranslationDict
): string {
  const entries = sortCatalogStockEntries(
    items
      .filter((i) => !i.is_deleted)
      .map((item) => {
        const existing = stockMap.get(item.id);
        if (existing) return existing;
        const hasConv =
          item.unit_mode === 'FARDO' &&
          item.units_per_bale !== null &&
          item.units_per_bale > 0;
        return {
          item,
          stock: 0,
          totalUnits: hasConv ? 0 : null,
          isLowStock: 0 <= getEffectiveMinStock(item.min_stock),
        };
      })
  );

  const lowCount = entries.filter((e) => e.isLowStock).length;

  const sheetData: (string | number)[][] = [
    [t.catalog.exportCatalogTitle],
    [t.common.generatedAt, formatDateTime(Date.now(), lang)],
    [t.catalog.totalRegisteredItems, entries.length],
    [t.catalog.totalLowStockItems, lowCount],
    [],
    [
      t.catalog.codigo,
      t.catalog.nombre,
      t.catalog.tipo,
      t.catalog.unitMode,
      t.catalog.currentStock,
      t.catalog.unitsPerBale,
      t.summary.equivalentUnits,
      t.catalog.minStock,
      t.catalog.statusLabel,
    ],
    ...entries.map((entry) => [
      entry.item.codigo.trim() || t.catalog.noCode,
      entry.item.nombre,
      entry.item.tipo,
      entry.item.unit_mode === 'FARDO' ? t.catalog.modeFardo : t.catalog.modeUnidad,
      entry.stock,
      entry.item.unit_mode === 'FARDO' && entry.item.units_per_bale !== null
        ? entry.item.units_per_bale
        : '-',
      entry.totalUnits !== null ? entry.totalUnits : '-',
      getEffectiveMinStock(entry.item.min_stock),
      entry.isLowStock ? t.catalog.lowStockBadge : t.catalog.statusOk,
    ]),
    [],
    [t.catalog.totalRegisteredItems, entries.length],
    [t.catalog.totalLowStockItems, lowCount],
  ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(sheetData);
  ws['!cols'] = [
    { wch: 16 },
    { wch: 28 },
    { wch: 18 },
    { wch: 14 },
    { wch: 14 },
    { wch: 16 },
    { wch: 18 },
    { wch: 14 },
    { wch: 14 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, t.nav.catalog.slice(0, 31));

  const filename = `BodegaApp_Catalogo_${formatFileDateStamp()}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

/**
 * 1b) Exporta el Catálogo completo de ítems activos a PDF.
 */
export function exportCatalogToPdf(
  items: Item[],
  stockMap: Map<string, ItemStockInfo>,
  lang: Language,
  t: TranslationDict
): string {
  const entries = sortCatalogStockEntries(
    items
      .filter((i) => !i.is_deleted)
      .map((item) => {
        const existing = stockMap.get(item.id);
        if (existing) return existing;
        const hasConv =
          item.unit_mode === 'FARDO' &&
          item.units_per_bale !== null &&
          item.units_per_bale > 0;
        return {
          item,
          stock: 0,
          totalUnits: hasConv ? 0 : null,
          isLowStock: 0 <= getEffectiveMinStock(item.min_stock),
        };
      })
  );

  const lowCount = entries.filter((e) => e.isLowStock).length;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

  doc.setFontSize(15);
  doc.setTextColor(15, 23, 42);
  doc.text(`${t.appName} — ${t.catalog.exportCatalogTitle}`, 14, 16);

  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(`${t.common.generatedAt}: ${formatDateTime(Date.now(), lang)}`, 14, 23);
  doc.text(
    `${t.catalog.totalRegisteredItems}: ${entries.length}  |  ${t.catalog.totalLowStockItems}: ${lowCount}`,
    14,
    28
  );

  autoTable(doc, {
    startY: 33,
    head: [
      [
        t.catalog.codigo,
        t.catalog.nombre,
        t.catalog.tipo,
        t.catalog.unitMode,
        t.catalog.currentStock,
        t.catalog.unitsPerBale,
        t.summary.equivalentUnits,
        t.catalog.minStock,
        t.catalog.statusLabel,
      ],
    ],
    body: entries.map((entry) => [
      entry.item.codigo.trim() || t.catalog.noCode,
      entry.item.nombre,
      entry.item.tipo,
      entry.item.unit_mode === 'FARDO' ? t.catalog.modeFardo : t.catalog.modeUnidad,
      String(entry.stock),
      entry.item.unit_mode === 'FARDO' && entry.item.units_per_bale !== null
        ? String(entry.item.units_per_bale)
        : '-',
      entry.totalUnits !== null ? String(entry.totalUnits) : '-',
      String(getEffectiveMinStock(entry.item.min_stock)),
      entry.isLowStock ? t.catalog.lowStockBadge : t.catalog.statusOk,
    ]),
    styles: { fontSize: 8.5, cellPadding: 2.2 },
    headStyles: { fillColor: [15, 23, 42], textColor: 255 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    didParseCell(data) {
      if (data.section === 'body' && data.column.index === 8) {
        if (data.cell.raw === t.catalog.lowStockBadge) {
          data.cell.styles.textColor = [220, 38, 38];
          data.cell.styles.fontStyle = 'bold';
        }
      }
    },
  });

  const filename = `BodegaApp_Catalogo_${formatFileDateStamp()}.pdf`;
  doc.save(filename);
  return filename;
}

/**
 * 2) Exporta únicamente los ítems activos con stock bajo (stock <= min_stock) a Excel (.xlsx).
 * Retorna null si no hay ítems con stock bajo para evitar generar archivos vacíos.
 */
export function exportLowStockToExcel(
  items: Item[],
  stockMap: Map<string, ItemStockInfo>,
  lang: Language,
  t: TranslationDict
): string | null {
  const lowEntries = sortLowStockEntries(
    items
      .filter((i) => !i.is_deleted)
      .map((item) => stockMap.get(item.id))
      .filter((info): info is ItemStockInfo => Boolean(info && info.isLowStock))
  );

  if (lowEntries.length === 0) return null;

  const sheetData: (string | number)[][] = [
    [t.catalog.exportLowStockTitle],
    [t.common.generatedAt, formatDateTime(Date.now(), lang)],
    [t.catalog.totalLowStockItems, lowEntries.length],
    [],
    [
      t.catalog.codigo,
      t.catalog.nombre,
      t.catalog.tipo,
      t.catalog.unitMode,
      t.catalog.currentStock,
      t.catalog.minStock,
      t.catalog.suggestedRestock,
      t.catalog.statusLabel,
    ],
    ...lowEntries.map((entry) => [
      entry.item.codigo.trim() || t.catalog.noCode,
      entry.item.nombre,
      entry.item.tipo,
      entry.item.unit_mode === 'FARDO' ? t.catalog.modeFardo : t.catalog.modeUnidad,
      entry.stock,
      getEffectiveMinStock(entry.item.min_stock),
      Math.max(0, getEffectiveMinStock(entry.item.min_stock) - entry.stock),
      t.catalog.lowStockBadge,
    ]),
    [],
    [t.catalog.totalLowStockItems, lowEntries.length],
  ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(sheetData);
  ws['!cols'] = [
    { wch: 16 },
    { wch: 28 },
    { wch: 18 },
    { wch: 14 },
    { wch: 14 },
    { wch: 14 },
    { wch: 18 },
    { wch: 14 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, t.dashboard.lowStockCount.slice(0, 31));

  const filename = `BodegaApp_StockBajo_${formatFileDateStamp()}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

/**
 * 2b) Exporta únicamente los ítems activos con stock bajo (stock <= min_stock) a PDF.
 * Retorna null si no hay ítems con stock bajo para evitar generar archivos vacíos.
 */
export function exportLowStockToPdf(
  items: Item[],
  stockMap: Map<string, ItemStockInfo>,
  lang: Language,
  t: TranslationDict
): string | null {
  const lowEntries = sortLowStockEntries(
    items
      .filter((i) => !i.is_deleted)
      .map((item) => stockMap.get(item.id))
      .filter((info): info is ItemStockInfo => Boolean(info && info.isLowStock))
  );

  if (lowEntries.length === 0) return null;

  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

  doc.setFontSize(15);
  doc.setTextColor(185, 28, 28);
  doc.text(`${t.appName} — ${t.catalog.exportLowStockTitle}`, 14, 16);

  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(`${t.common.generatedAt}: ${formatDateTime(Date.now(), lang)}`, 14, 23);
  doc.text(`${t.catalog.totalLowStockItems}: ${lowEntries.length}`, 14, 28);

  autoTable(doc, {
    startY: 33,
    head: [
      [
        t.catalog.codigo,
        t.catalog.nombre,
        t.catalog.tipo,
        t.catalog.unitMode,
        t.catalog.currentStock,
        t.catalog.minStock,
        t.catalog.suggestedRestock,
        t.catalog.statusLabel,
      ],
    ],
    body: lowEntries.map((entry) => [
      entry.item.codigo.trim() || t.catalog.noCode,
      entry.item.nombre,
      entry.item.tipo,
      entry.item.unit_mode === 'FARDO' ? t.catalog.modeFardo : t.catalog.modeUnidad,
      String(entry.stock),
      String(getEffectiveMinStock(entry.item.min_stock)),
      String(Math.max(0, getEffectiveMinStock(entry.item.min_stock) - entry.stock)),
      t.catalog.lowStockBadge,
    ]),
    styles: { fontSize: 8.5, cellPadding: 2.2 },
    headStyles: { fillColor: [185, 28, 28], textColor: 255 },
    alternateRowStyles: { fillColor: [254, 242, 242] },
  });

  const filename = `BodegaApp_StockBajo_${formatFileDateStamp()}.pdf`;
  doc.save(filename);
  return filename;
}
