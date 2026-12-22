import React, { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Plus,
  Search,
  Package,
  Pencil,
  Trash2,
  X,
  ImagePlus,
  Camera,
  AlertTriangle,
  SlidersHorizontal,
  Download,
  FileSpreadsheet,
  FileText,
} from 'lucide-react';
import {
  DEFAULT_MIN_STOCK,
  createBaseFields,
  db,
  getEffectiveMinStock,
  isCodigoTaken,
  softDeleteItem,
  touchFields,
} from '../db/db';
import type { Item, ItemStockInfo, Transfer, TransferItem, UnitMode } from '../types';
import { usePreferences } from '../context/PreferencesContext';
import { compressImagesToBase64 } from '../utils/imageCompressor';
import { formatQuantityLabel } from '../utils/formatters';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { AdjustStockModal } from '../components/ui/AdjustStockModal';
import { CameraModal } from '../components/ui/CameraModal';
import {
  exportCatalogToExcel,
  exportCatalogToPdf,
  exportLowStockToExcel,
  exportLowStockToPdf,
} from '../services/exportService';
import { syncService } from '../services/SyncService';

interface CatalogPageProps {
  items: Item[];
  stockMap: Map<string, ItemStockInfo>;
  openCreateToken?: number;
}

interface ItemFormState {
  codigo: string;
  nombre: string;
  tipo: string;
  unit_mode: UnitMode;
  units_per_bale: string;
  min_stock: string;
  initial_stock: string;
  images: string[];
}

const emptyForm: ItemFormState = {
  codigo: '',
  nombre: '',
  tipo: '',
  unit_mode: 'UNIDAD',
  units_per_bale: '',
  min_stock: String(DEFAULT_MIN_STOCK),
  initial_stock: '0',
  images: [],
};

export const CatalogPage: React.FC<CatalogPageProps> = ({
  items,
  stockMap,
  openCreateToken = 0,
}) => {
  const { t, language } = usePreferences();
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  const [form, setForm] = useState<ItemFormState>(emptyForm);
  const [formError, setFormError] = useState('');
  const [compressing, setCompressing] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Item | null>(null);
  const [deleteImageIdx, setDeleteImageIdx] = useState<number | null>(null);
  const [adjustTarget, setAdjustTarget] = useState<Item | null>(null);
  const [previewImages, setPreviewImages] = useState<string[] | null>(null);
  const [previewIndex, setPreviewIndex] = useState(0);

  const activeItems = useMemo(() => items.filter((i) => !i.is_deleted), [items]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    activeItems.forEach((i) => {
      if (i.tipo.trim()) set.add(i.tipo.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [activeItems]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activeItems
      .filter((item) => {
        if (typeFilter !== 'ALL' && item.tipo.trim() !== typeFilter) return false;
        if (!q) return true;
        return (
          item.codigo.toLowerCase().includes(q) ||
          item.nombre.toLowerCase().includes(q) ||
          item.tipo.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const ac = a.codigo.trim();
        const bc = b.codigo.trim();
        if (ac && bc) return ac.localeCompare(bc, undefined, { numeric: true });
        if (ac) return -1;
        if (bc) return 1;
        return a.nombre.localeCompare(b.nombre);
      });
  }, [activeItems, search, typeFilter]);

  const openCreate = () => {
    setEditingItem(null);
    setForm(emptyForm);
    setFormError('');
    setModalOpen(true);
  };

  useEffect(() => {
    if (openCreateToken > 0) {
      openCreate();
    }
  }, [openCreateToken]);

  const openEdit = (item: Item) => {
    setEditingItem(item);
    setForm({
      codigo: item.codigo,
      nombre: item.nombre,
      tipo: item.tipo,
      unit_mode: item.unit_mode,
      units_per_bale: item.units_per_bale !== null ? String(item.units_per_bale) : '',
      min_stock: String(getEffectiveMinStock(item.min_stock)),
      initial_stock: '0',
      images: [...(item.images ?? [])],
    });
    setFormError('');
    setModalOpen(true);
  };

  const handleImageUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setCompressing(true);
    try {
      const compressed = await compressImagesToBase64(files, {
        maxDimension: 500,
        quality: 0.78,
      });
      setForm((prev) => ({ ...prev, images: [...prev.images, ...compressed] }));
    } catch {
      setFormError(t.common.error);
    } finally {
      setCompressing(false);
      e.target.value = '';
    }
  };

  const requestRemoveImage = (index: number) => {
    setDeleteImageIdx(index);
  };

  const confirmRemoveImage = () => {
    if (deleteImageIdx === null) return;
    setForm((prev) => ({
      ...prev,
      images: prev.images.filter((_, idx) => idx !== deleteImageIdx),
    }));
    setDeleteImageIdx(null);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const codigo = form.codigo.trim();
    const nombre = form.nombre.trim();
    const tipo = form.tipo.trim();

    if (!nombre || !tipo) {
      setFormError(`${t.catalog.nombre} / ${t.catalog.tipo}`);
      return;
    }

    if (codigo) {
      const taken = await isCodigoTaken(codigo, editingItem?.id);
      if (taken) {
        setFormError(t.catalog.duplicateCode);
        return;
      }
    }

    const rawUnitsPerBale =
      form.unit_mode === 'FARDO' && form.units_per_bale.trim() !== ''
        ? Number(form.units_per_bale)
        : null;
    const unitsPerBale =
      rawUnitsPerBale !== null && Number.isFinite(rawUnitsPerBale) && rawUnitsPerBale > 0
        ? rawUnitsPerBale
        : null;

    const minStockRaw = form.min_stock.trim();
    const minStockNum = minStockRaw === '' ? DEFAULT_MIN_STOCK : Number(minStockRaw);
    const minStock =
      Number.isFinite(minStockNum) && minStockNum >= 0 ? minStockNum : DEFAULT_MIN_STOCK;

    if (editingItem) {
      await db.items.update(editingItem.id, {
        codigo,
        nombre,
        tipo,
        unit_mode: form.unit_mode,
        units_per_bale: unitsPerBale,
        min_stock: minStock,
        images: form.images,
        ...touchFields(),
      });
    } else {
      const initialStockNum = Number(form.initial_stock);
      const initialStock =
        Number.isFinite(initialStockNum) && initialStockNum > 0
          ? initialStockNum
          : 0;

      const newItem: Item = {
        ...createBaseFields(),
        codigo,
        nombre,
        tipo,
        unit_mode: form.unit_mode,
        units_per_bale: unitsPerBale,
        min_stock: minStock,
        images: form.images,
      };

      if (initialStock > 0) {
        const now = Date.now();
        const initTransfer: Transfer = {
          ...createBaseFields(),
          type: 'ENTRADA',
          person: 'Inventario inicial',
          detail: 'Stock inicial al registrar producto',
          timestamp: now,
        };
        const initLine: TransferItem = {
          ...createBaseFields(),
          transfer_id: initTransfer.id,
          item_id: newItem.id,
          quantity: initialStock,
          unit_mode: newItem.unit_mode,
        };
        await db.transaction('rw', db.items, db.transfers, db.transfer_items, async () => {
          await db.items.add(newItem);
          await db.transfers.add(initTransfer);
          await db.transfer_items.add(initLine);
        });
      } else {
        await db.items.add(newItem);
      }
    }

    syncService.notifyLocalChange();
    setModalOpen(false);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    await softDeleteItem(deleteTarget.id);
    syncService.notifyLocalChange();
    setDeleteTarget(null);
  };

  const handleExportCatalog = (format: 'xlsx' | 'pdf') => {
    setNotice(null);
    if (format === 'xlsx') exportCatalogToExcel(items, stockMap, language, t);
    else exportCatalogToPdf(items, stockMap, language, t);
    setExportMenuOpen(false);
  };

  const handleExportLowStock = (format: 'xlsx' | 'pdf') => {
    setNotice(null);
    const res =
      format === 'xlsx'
        ? exportLowStockToExcel(items, stockMap, language, t)
        : exportLowStockToPdf(items, stockMap, language, t);
    setExportMenuOpen(false);
    if (!res) {
      setNotice(t.catalog.noLowStockToExport);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t.catalog.title}</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {filteredItems.length} / {activeItems.length}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <button
              type="button"
              onClick={() => setExportMenuOpen((v) => !v)}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold px-3.5 py-2.5 text-sm transition-colors"
            >
              <Download className="w-4 h-4" />
              <span>{t.catalog.exportBtn}</span>
            </button>
            {exportMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-30"
                  onClick={() => setExportMenuOpen(false)}
                  aria-hidden="true"
                />
                <div className="absolute left-0 sm:left-auto sm:right-0 mt-1.5 z-40 w-64 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl p-2 space-y-2">
                  <div>
                    <p className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      {t.catalog.exportCatalog}
                    </p>
                    <div className="grid grid-cols-2 gap-1.5 px-1">
                      <button
                        type="button"
                        onClick={() => handleExportCatalog('xlsx')}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        <span>Excel</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExportCatalog('pdf')}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-900/50"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>PDF</span>
                      </button>
                    </div>
                  </div>
                  <div className="border-t border-slate-100 dark:border-slate-800 pt-2">
                    <p className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-red-600 dark:text-red-400">
                      {t.catalog.exportLowStock}
                    </p>
                    <div className="grid grid-cols-2 gap-1.5 px-1">
                      <button
                        type="button"
                        onClick={() => handleExportLowStock('xlsx')}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        <span>Excel</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExportLowStock('pdf')}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-900/50"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>PDF</span>
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={openCreate}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold px-4 py-2.5 text-sm shadow-sm transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>{t.catalog.newItem}</span>
          </button>
        </div>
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

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.catalog.searchPlaceholder}
            className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pl-10 pr-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          <option value="ALL">
            {t.catalog.filterByType}: {t.common.all}
          </option>
          {categories.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
      </div>

      {/* Product Grid */}
      {filteredItems.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-10 text-center text-slate-500 dark:text-slate-400">
          <Package className="w-10 h-10 mx-auto mb-2 opacity-50" />
          <p className="text-sm">{t.common.noData}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredItems.map((item) => {
            const info = stockMap.get(item.id);
            const stock = info?.stock ?? 0;
            const effectiveMinStock = getEffectiveMinStock(item.min_stock);
            const isLow = info?.isLowStock ?? stock <= effectiveMinStock;
            const hasImages = (item.images?.length ?? 0) > 0;

            return (
              <div
                key={item.id}
                className={`rounded-2xl bg-white dark:bg-slate-900 border overflow-hidden flex flex-row sm:flex-col shadow-xs transition-colors ${
                  isLow
                    ? 'border-red-300 dark:border-red-800/80'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="relative w-24 min-h-24 self-stretch m-2.5 mr-0 rounded-xl sm:m-0 sm:rounded-none sm:w-full sm:aspect-[4/3] shrink-0 bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  {hasImages ? (
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewImages(item.images);
                        setPreviewIndex(0);
                      }}
                      className="w-full h-full block"
                    >
                      <img
                        src={item.images[0]}
                        alt={item.nombre}
                        className="w-full h-full object-cover"
                      />
                    </button>
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-slate-400">
                      <Package className="w-8 h-8 sm:w-12 sm:h-12" />
                    </div>
                  )}

                  {item.images.length > 1 && (
                    <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded-full bg-black/70 text-white text-[10px] font-medium">
                      +{item.images.length - 1}
                    </span>
                  )}

                  {isLow && (
                    <span className="hidden sm:inline-flex items-center gap-1 absolute top-2 left-2 px-2.5 py-1 rounded-full bg-red-600 text-white text-xs font-bold shadow-sm">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {t.catalog.lowStockBadge}
                    </span>
                  )}

                  <span className="hidden sm:inline-block absolute top-2 right-2 px-2 py-0.5 rounded-full bg-slate-900/75 text-white text-[11px] font-semibold">
                    {item.unit_mode === 'FARDO' ? t.catalog.modeFardo : t.catalog.modeUnidad}
                  </span>
                </div>

                <div className="p-2.5 sm:p-4 flex-1 min-w-0 flex flex-col justify-between gap-2 sm:gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {item.codigo.trim() ? (
                          <span className="font-mono text-[11px] sm:text-xs font-bold px-1.5 sm:px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300">
                            #{item.codigo}
                          </span>
                        ) : (
                          <span className="text-[10px] sm:text-[11px] font-medium px-1.5 sm:px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                            {t.catalog.noCode}
                          </span>
                        )}
                        <span className="sm:hidden text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-slate-900/80 dark:bg-slate-700 text-white">
                          {item.unit_mode === 'FARDO' ? t.catalog.modeFardo : t.catalog.modeUnidad}
                        </span>
                        {isLow && (
                          <span className="sm:hidden inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-bold">
                            <AlertTriangle className="w-2.5 h-2.5" />
                            {t.catalog.lowStockBadge}
                          </span>
                        )}
                      </div>
                      {item.tipo && (
                        <span className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 truncate max-w-[120px]">
                          {item.tipo}
                        </span>
                      )}
                    </div>
                    <h3 className="mt-1 font-bold text-sm sm:text-base leading-snug line-clamp-2">
                      {item.nombre}
                    </h3>
                  </div>

                  <div className="space-y-1.5 sm:space-y-2">
                    <div
                      className={`rounded-lg sm:rounded-xl px-2.5 py-1.5 sm:px-3 sm:py-2 text-xs sm:text-sm font-semibold ${
                        isLow
                          ? 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
                          : 'bg-slate-50 dark:bg-slate-800/80 text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      <span className="hidden sm:block text-[11px] font-normal opacity-75">
                        {t.catalog.currentStock} ({t.catalog.minStock}: {effectiveMinStock})
                      </span>
                      <span className="block truncate">
                        {formatQuantityLabel(stock, item.unit_mode, item.units_per_bale, t)}
                      </span>
                    </div>

                    <div className="flex gap-1.5 sm:gap-2">
                      <button
                        type="button"
                        onClick={() => setAdjustTarget(item)}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg sm:rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/70 py-1.5 sm:py-2 px-2 text-[11px] sm:text-xs font-bold hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{t.catalog.adjustTitle}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openEdit(item)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg sm:rounded-xl border border-slate-200 dark:border-slate-700 py-1.5 sm:py-2 px-2.5 sm:px-3 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                        aria-label={t.common.edit}
                        title={t.common.edit}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">{t.common.edit}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(item)}
                        className="inline-flex items-center justify-center rounded-lg sm:rounded-xl border border-red-200 dark:border-red-900/50 px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                        aria-label={t.common.delete}
                        title={t.common.delete}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 sm:p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl">
            <div className="sticky top-0 flex items-center justify-between px-5 py-4 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 z-10">
              <h2 className="text-lg font-bold">
                {editingItem ? t.catalog.editItem : t.catalog.newItem}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-5 space-y-4">
              {formError && (
                <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold mb-1">
                    {t.catalog.codigo} ({t.common.optional})
                  </label>
                  <input
                    type="text"
                    value={form.codigo}
                    onChange={(e) => setForm({ ...form, codigo: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">{t.catalog.tipo} *</label>
                  <input
                    type="text"
                    required
                    list="catalog-categories"
                    value={form.tipo}
                    onChange={(e) => setForm({ ...form, tipo: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <datalist id="catalog-categories">
                    {categories.map((cat) => (
                      <option key={cat} value={cat} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1">{t.catalog.nombre} *</label>
                <input
                  type="text"
                  required
                  value={form.nombre}
                  onChange={(e) => setForm({ ...form, nombre: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold mb-1">{t.catalog.unitMode}</label>
                  <div className="grid grid-cols-2 gap-2">
                    {(['UNIDAD', 'FARDO'] as UnitMode[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setForm({ ...form, unit_mode: mode })}
                        className={`rounded-xl py-2 text-xs font-bold border transition-colors ${
                          form.unit_mode === mode
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {mode === 'FARDO' ? t.catalog.modeFardo : t.catalog.modeUnidad}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1">{t.catalog.minStock}</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={form.min_stock}
                    onChange={(e) => setForm({ ...form, min_stock: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              {!editingItem && (
                <div>
                  <label className="block text-xs font-semibold mb-1">
                    {t.catalog.initialStock} ({t.common.optional})
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={form.initial_stock}
                    onChange={(e) => setForm({ ...form, initial_stock: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    {t.catalog.initialStockHint}
                  </p>
                </div>
              )}

              {form.unit_mode === 'FARDO' && (
                <div>
                  <label className="block text-xs font-semibold mb-1">
                    {t.catalog.unitsPerBale} ({t.common.optional})
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={form.units_per_bale}
                    onChange={(e) => setForm({ ...form, units_per_bale: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    {t.catalog.unitsPerBaleHint}
                  </p>
                </div>
              )}

              {/* Multi-image upload & integrated camera */}
              <div className="space-y-2.5">
                <label className="block text-xs font-semibold">{t.catalog.images}</label>
                <div className="flex flex-wrap gap-2">
                  {form.images.map((src, idx) => (
                    <div key={idx} className="relative w-20 h-20 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700">
                      <img src={src} alt="" className="w-full h-full object-cover" />
                      <button
                        type="button"
                        onClick={() => requestRemoveImage(idx)}
                        className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/75 text-white flex items-center justify-center"
                        aria-label={t.catalog.deleteImageTitle}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={compressing}
                    onClick={() => setCameraOpen(true)}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-blue-200 dark:border-blue-800/70 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 py-2.5 px-3 text-xs font-bold disabled:opacity-50 transition-colors"
                  >
                    <Camera className="w-4 h-4 shrink-0" />
                    <span>{t.catalog.takePhoto}</span>
                  </button>

                  <label className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 py-2.5 px-3 text-xs font-bold cursor-pointer transition-colors">
                    <ImagePlus className="w-4 h-4 shrink-0" />
                    <span>{compressing ? '...' : t.catalog.uploadGallery}</span>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={handleImageUpload}
                      disabled={compressing}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-xl px-4 py-2 text-sm font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t.common.cancel}
                </button>
                <button
                  type="submit"
                  disabled={compressing}
                  className="rounded-xl px-5 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
                >
                  {t.common.save}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Gallery Preview Modal */}
      {previewImages && previewImages.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/90 p-4"
          onClick={() => setPreviewImages(null)}
        >
          <button
            type="button"
            onClick={() => setPreviewImages(null)}
            className="absolute top-4 right-4 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
          >
            <X className="w-6 h-6" />
          </button>
          <img
            src={previewImages[previewIndex]}
            alt=""
            onClick={(e) => e.stopPropagation()}
            className="max-h-[75vh] max-w-full rounded-xl object-contain"
          />
          {previewImages.length > 1 && (
            <div
              className="flex gap-2 mt-4 overflow-x-auto max-w-full"
              onClick={(e) => e.stopPropagation()}
            >
              {previewImages.map((src, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setPreviewIndex(idx)}
                  className={`w-14 h-14 rounded-lg overflow-hidden border-2 shrink-0 ${
                    idx === previewIndex ? 'border-blue-500' : 'border-transparent opacity-60'
                  }`}
                >
                  <img src={src} alt="" className="w-full h-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={t.catalog.deleteConfirmTitle}
        body={t.catalog.deleteConfirmBody}
        confirmLabel={t.common.confirmDelete}
        cancelLabel={t.common.cancel}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={deleteImageIdx !== null}
        title={t.catalog.deleteImageTitle}
        body={t.catalog.deleteImageBody}
        confirmLabel={t.common.confirmDelete}
        cancelLabel={t.common.cancel}
        onConfirm={confirmRemoveImage}
        onCancel={() => setDeleteImageIdx(null)}
      />

      <AdjustStockModal
        open={Boolean(adjustTarget)}
        item={adjustTarget}
        currentStock={adjustTarget ? (stockMap.get(adjustTarget.id)?.stock ?? 0) : 0}
        onClose={() => setAdjustTarget(null)}
      />

      <CameraModal
        open={cameraOpen}
        onCapture={(dataUrl) =>
          setForm((prev) => ({ ...prev, images: [...prev.images, dataUrl] }))
        }
        onClose={() => setCameraOpen(false)}
      />
    </div>
  );
};
