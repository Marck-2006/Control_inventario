import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Plus,
  Trash2,
  CheckCircle2,
  ShoppingCart,
  Package,
  Search,
  X,
} from 'lucide-react';
import { createBaseFields, db, getItemStockInfo } from '../db/db';
import { syncService } from '../services/SyncService';
import type {
  Item,
  ItemStockInfo,
  Transfer,
  TransferItem,
  TransferType,
} from '../types';
import { usePreferences } from '../context/PreferencesContext';
import { formatQuantityLabel } from '../utils/formatters';

interface TransferPageProps {
  items: Item[];
  stockMap: Map<string, ItemStockInfo>;
  transfers: Transfer[];
}

interface CartLine {
  item_id: string;
  quantity: number;
}

export const TransferPage: React.FC<TransferPageProps> = ({
  items,
  stockMap,
  transfers,
}) => {
  const { t } = usePreferences();

  const [type, setType] = useState<TransferType>('SALIDA');
  const [person, setPerson] = useState('');
  const [area, setArea] = useState('');
  const [detail, setDetail] = useState('');

  const [selectedItemId, setSelectedItemId] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [quantityInput, setQuantityInput] = useState('1');
  const [cart, setCart] = useState<CartLine[]>([]);

  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [saving, setSaving] = useState(false);

  const comboboxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (comboboxRef.current && !comboboxRef.current.contains(event.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const activeItems = useMemo(
    () =>
      items
        .filter((i) => !i.is_deleted)
        .sort((a, b) => {
          const ac = a.codigo.trim();
          const bc = b.codigo.trim();
          if (ac && bc) return ac.localeCompare(bc, undefined, { numeric: true });
          if (ac) return -1;
          if (bc) return 1;
          return a.nombre.localeCompare(b.nombre);
        }),
    [items]
  );

  const itemMap = useMemo(() => {
    const map = new Map<string, Item>();
    activeItems.forEach((i) => map.set(i.id, i));
    return map;
  }, [activeItems]);

  const filteredOptions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeItems;
    return activeItems.filter((item) => {
      return (
        item.codigo.toLowerCase().includes(q) ||
        item.nombre.toLowerCase().includes(q) ||
        item.tipo.toLowerCase().includes(q)
      );
    });
  }, [activeItems, searchQuery]);

  const selectedItem = selectedItemId ? itemMap.get(selectedItemId) ?? null : null;

  const getCartQty = (itemId: string): number =>
    cart.find((c) => c.item_id === itemId)?.quantity ?? 0;

  const getRemainingStock = (itemId: string): number => {
    const current = stockMap.get(itemId)?.stock ?? 0;
    return Math.max(0, current - getCartQty(itemId));
  };

  const selectedRemainingStock = selectedItem ? getRemainingStock(selectedItem.id) : 0;
  const qtyNum = Number(quantityInput);
  const isSalida = type === 'SALIDA';
  const selectedOutOfStock = Boolean(selectedItem && isSalida && selectedRemainingStock <= 0);
  const selectedExceedsStock = Boolean(
    selectedItem && isSalida && Number.isFinite(qtyNum) && qtyNum > selectedRemainingStock
  );

  const knownPeople = useMemo(() => {
    const set = new Set<string>();
    transfers.forEach((tr) => {
      if (!tr.is_deleted && tr.person.trim()) set.add(tr.person.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [transfers]);

  const knownAreas = useMemo(() => {
    const set = new Set<string>();
    transfers.forEach((tr) => {
      if (!tr.is_deleted && tr.area?.trim()) set.add(tr.area.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [transfers]);

  const handleSelectItem = (item: Item) => {
    setSelectedItemId(item.id);
    setSearchQuery(item.codigo.trim() ? `#${item.codigo} — ${item.nombre}` : item.nombre);
    setDropdownOpen(false);
    setError('');
    setSuccessMsg('');
  };

  const clearSelection = () => {
    setSelectedItemId('');
    setSearchQuery('');
    setDropdownOpen(true);
    setError('');
  };

  const handleAddToCart = () => {
    setError('');
    setSuccessMsg('');
    if (!selectedItem) return;

    const qty = Number(quantityInput);
    if (!Number.isFinite(qty) || qty <= 0) return;

    if (isSalida) {
      const available = getRemainingStock(selectedItem.id);
      if (available <= 0) {
        setError(`${t.transfer.insufficientStockItem} ${selectedItem.nombre} (${t.transfer.outOfStock})`);
        return;
      }
      if (qty > available) {
        setError(
          `${t.transfer.insufficientStockItem} ${selectedItem.nombre} (${t.transfer.availableStock}: ${available})`
        );
        return;
      }
    }

    setCart((prev) => {
      const idx = prev.findIndex((c) => c.item_id === selectedItem.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: next[idx].quantity + qty };
        return next;
      }
      return [...prev, { item_id: selectedItem.id, quantity: qty }];
    });

    setSelectedItemId('');
    setSearchQuery('');
    setQuantityInput('1');
  };

  const updateCartQty = (itemId: string, nextQty: number) => {
    setError('');
    if (!Number.isFinite(nextQty) || nextQty <= 0) {
      setCart((prev) => prev.filter((c) => c.item_id !== itemId));
      return;
    }

    if (isSalida) {
      const maxStock = Math.max(0, stockMap.get(itemId)?.stock ?? 0);
      if (nextQty > maxStock) {
        const item = itemMap.get(itemId);
        setError(
          `${t.transfer.insufficientStockItem} ${item?.nombre ?? ''} (${t.transfer.availableStock}: ${maxStock})`
        );
        setCart((prev) =>
          prev.map((c) => (c.item_id === itemId ? { ...c, quantity: maxStock } : c))
        );
        return;
      }
    }

    setCart((prev) =>
      prev.map((c) => (c.item_id === itemId ? { ...c, quantity: nextQty } : c))
    );
  };

  const removeFromCart = (itemId: string) => {
    setCart((prev) => prev.filter((c) => c.item_id !== itemId));
    setError('');
  };

  const totalCodes = cart.length;
  const totalQuantity = cart.reduce((sum, c) => sum + c.quantity, 0);

  const handleConfirm = async () => {
    setError('');
    setSuccessMsg('');

    if (!person.trim()) {
      setError(t.transfer.validationPerson);
      return;
    }
    if (cart.length === 0) {
      setError(t.transfer.validationEmptyCart);
      return;
    }

    setSaving(true);
    try {
      // Re-validación estricta contra el stock actual de IndexedDB antes de guardar
      if (isSalida) {
        for (const c of cart) {
          const freshInfo = await getItemStockInfo(c.item_id);
          const available = Math.max(0, freshInfo?.stock ?? 0);
          const label = freshInfo?.item.nombre ?? itemMap.get(c.item_id)?.nombre ?? c.item_id;
          if (!freshInfo || available <= 0 || c.quantity > available) {
            setError(
              `${t.transfer.insufficientStockItem} ${label} (${t.transfer.availableStock}: ${available})`
            );
            setSaving(false);
            return;
          }
        }
      }

      const now = Date.now();
      const transfer: Transfer = {
        ...createBaseFields(),
        type,
        person: person.trim(),
        area: area.trim() || undefined,
        detail: detail.trim() || undefined,
        timestamp: now,
      };

      const lines: TransferItem[] = cart.map((c) => {
        const item = itemMap.get(c.item_id);
        return {
          ...createBaseFields(),
          transfer_id: transfer.id,
          item_id: c.item_id,
          quantity: c.quantity,
          unit_mode: item?.unit_mode ?? 'UNIDAD',
        };
      });

      await db.transaction('rw', db.transfers, db.transfer_items, async () => {
        await db.transfers.add(transfer);
        await db.transfer_items.bulkAdd(lines);
      });

      syncService.notifyLocalChange();
      setCart([]);
      setDetail('');
      setSuccessMsg(t.transfer.savedMessage);
    } catch {
      setError(t.common.error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t.transfer.title}</h1>
      </div>

      {error && (
        <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 px-4 py-3 text-sm font-medium text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {successMsg && (
        <div className="flex items-center gap-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Encabezado */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => {
              setType('ENTRADA');
              setError('');
            }}
            className={`flex items-center justify-center gap-2 rounded-xl py-3 font-bold text-sm border transition-colors ${
              type === 'ENTRADA'
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <ArrowDownLeft className="w-5 h-5" />
            <span>{t.transfer.entrada}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setType('SALIDA');
              setError('');
            }}
            className={`flex items-center justify-center gap-2 rounded-xl py-3 font-bold text-sm border transition-colors ${
              type === 'SALIDA'
                ? 'bg-amber-500 text-white border-amber-500 shadow-sm'
                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <ArrowUpRight className="w-5 h-5" />
            <span>{t.transfer.salida}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
          <div>
            <label className="block text-xs font-semibold mb-1">{t.transfer.person} *</label>
            <input
              type="text"
              list="known-people"
              value={person}
              onChange={(e) => setPerson(e.target.value)}
              placeholder={t.transfer.personPlaceholder}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <datalist id="known-people">
              {knownPeople.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1">
              {t.transfer.area} ({t.common.optional})
            </label>
            <input
              type="text"
              list="known-areas"
              value={area}
              onChange={(e) => setArea(e.target.value)}
              placeholder={t.transfer.areaPlaceholder}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <datalist id="known-areas">
              {knownAreas.map((a) => (
                <option key={a} value={a} />
              ))}
            </datalist>
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold mb-1">
            {t.transfer.detail} ({t.common.optional})
          </label>
          <input
            type="text"
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </section>

      {/* Combobox / Buscador con lista desplegable para agregar múltiples códigos */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-bold text-sm">{t.transfer.addProduct}</h2>
          {selectedItem && isSalida && (
            <span
              className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${
                selectedRemainingStock <= 0
                  ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300'
                  : 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
              }`}
            >
              {t.transfer.availableStock}: {selectedRemainingStock}{' '}
              {selectedItem.unit_mode === 'FARDO' ? t.common.bales : t.common.units}
            </span>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-3">
          {/* Searchable Combobox */}
          <div ref={comboboxRef} className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onFocus={() => setDropdownOpen(true)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (selectedItemId) setSelectedItemId('');
                setDropdownOpen(true);
              }}
              placeholder={t.transfer.searchProductPlaceholder}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 pl-10 pr-9 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            {(searchQuery || selectedItemId) && (
              <button
                type="button"
                onClick={clearSelection}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label={t.common.clear}
              >
                <X className="w-4 h-4" />
              </button>
            )}

            {dropdownOpen && (
              <div className="absolute left-0 right-0 mt-1.5 z-30 max-h-72 overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl divide-y divide-slate-100 dark:divide-slate-800">
                {filteredOptions.length === 0 ? (
                  <div className="px-4 py-5 text-center text-sm text-slate-500 dark:text-slate-400">
                    {t.transfer.noProductsFound}
                  </div>
                ) : (
                  filteredOptions.map((item) => {
                    const remaining = isSalida
                      ? getRemainingStock(item.id)
                      : stockMap.get(item.id)?.stock ?? 0;
                    const stockTxt = formatQuantityLabel(
                      remaining,
                      item.unit_mode,
                      item.units_per_bale,
                      t
                    );
                    const noStock = isSalida && remaining <= 0;

                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSelectItem(item)}
                        className={`w-full flex items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-blue-50 dark:hover:bg-blue-950/30 ${
                          noStock ? 'opacity-65' : ''
                        }`}
                      >
                        {item.images[0] ? (
                          <img
                            src={item.images[0]}
                            alt={item.nombre}
                            className="w-10 h-10 rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center shrink-0">
                            <Package className="w-5 h-5" />
                          </div>
                        )}

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {item.codigo.trim() ? (
                              <span className="font-mono text-[11px] font-bold px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 shrink-0">
                                #{item.codigo}
                              </span>
                            ) : (
                              <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 shrink-0">
                                {t.catalog.noCode}
                              </span>
                            )}
                            <span className="font-semibold text-sm truncate">
                              {item.nombre}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 mt-0.5 text-xs">
                            <span className="text-slate-500 dark:text-slate-400 truncate">
                              {item.tipo}
                            </span>
                            <span
                              className={`font-semibold shrink-0 ${
                                noStock
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {stockTxt}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          <input
            type="number"
            min="1"
            max={selectedItem && isSalida ? selectedRemainingStock : undefined}
            step="1"
            value={quantityInput}
            onChange={(e) => {
              setQuantityInput(e.target.value);
              setError('');
            }}
            placeholder={t.transfer.quantity}
            className={`w-full sm:w-28 rounded-xl border bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-sm text-center font-semibold focus:outline-none focus:ring-2 ${
              selectedOutOfStock || selectedExceedsStock
                ? 'border-red-500 focus:ring-red-500'
                : 'border-slate-300 dark:border-slate-700 focus:ring-blue-500'
            }`}
          />

          <button
            type="button"
            onClick={handleAddToCart}
            disabled={!selectedItem || selectedOutOfStock || selectedExceedsStock}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white font-semibold px-4 py-2.5 text-sm transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>{t.transfer.addToCart}</span>
          </button>
        </div>

        {(selectedOutOfStock || selectedExceedsStock) && (
          <p className="text-xs font-medium text-red-600 dark:text-red-400">
            {selectedOutOfStock ? t.transfer.outOfStock : t.transfer.insufficientStock}
          </p>
        )}
      </section>

      {/* Carrito */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="font-bold flex items-center gap-2">
            <ShoppingCart className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <span>{t.transfer.cartTitle}</span>
          </h2>
          <div className="flex items-center gap-2 text-xs font-semibold">
            <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800">
              {t.transfer.totalCodes}: {totalCodes}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300">
              {t.transfer.totalItems}: {totalQuantity}
            </span>
          </div>
        </div>

        {cart.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            <Package className="w-8 h-8 mx-auto mb-2 opacity-40" />
            <p>{t.transfer.cartEmpty}</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {cart.map((line) => {
              const item = itemMap.get(line.item_id);
              if (!item) return null;
              const maxAllowed = isSalida ? Math.max(0, stockMap.get(item.id)?.stock ?? 0) : undefined;
              return (
                <div
                  key={line.item_id}
                  className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-sm truncate">
                      {item.codigo.trim() ? (
                        <span className="font-mono text-blue-600 dark:text-blue-400 mr-1.5">
                          #{item.codigo}
                        </span>
                      ) : null}
                      {item.nombre}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {formatQuantityLabel(
                        line.quantity,
                        item.unit_mode,
                        item.units_per_bale,
                        t
                      )}
                      {isSalida && maxAllowed !== undefined && (
                        <span className="ml-2 text-blue-600 dark:text-blue-400">
                          ({t.transfer.availableStock}: {maxAllowed})
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      type="number"
                      min="1"
                      max={maxAllowed}
                      step="1"
                      value={line.quantity}
                      onChange={(e) =>
                        updateCartQty(line.item_id, Number(e.target.value))
                      }
                      className="w-20 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1.5 text-sm text-center font-bold"
                    />
                    <button
                      type="button"
                      onClick={() => removeFromCart(line.item_id)}
                      className="rounded-lg p-2 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                      aria-label={t.common.delete}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="p-4 sm:p-5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-sm">
            <span className="text-slate-500 dark:text-slate-400">
              {t.transfer.totalCodes}: <strong>{totalCodes}</strong> · {t.transfer.totalItems}:{' '}
              <strong>{totalQuantity}</strong>
            </span>
          </div>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={saving || cart.length === 0}
            className={`rounded-xl px-6 py-3 font-bold text-sm text-white shadow-sm disabled:opacity-40 transition-colors ${
              type === 'ENTRADA'
                ? 'bg-emerald-600 hover:bg-emerald-700'
                : 'bg-amber-500 hover:bg-amber-600'
            }`}
          >
            {saving ? t.common.loading : t.transfer.confirmOperation}
          </button>
        </div>
      </section>
    </div>
  );
};
