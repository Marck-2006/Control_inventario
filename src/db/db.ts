import Dexie, { type Table } from 'dexie';
import type {
  BaseEntity,
  Item,
  ItemStockInfo,
  Transfer,
  TransferItem,
} from '../types';

export const DEFAULT_MIN_STOCK = 10;

export function getEffectiveMinStock(value: number | null | undefined): number {
  if (
    value === null ||
    value === undefined ||
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0
  ) {
    return DEFAULT_MIN_STOCK;
  }
  return value;
}

export const generateId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

export const createBaseFields = (): BaseEntity => {
  const now = Date.now();
  return {
    id: generateId(),
    created_at: now,
    updated_at: now,
    is_deleted: false,
  };
};

export const touchFields = () => ({
  updated_at: Date.now(),
});

export class BodegaDB extends Dexie {
  items!: Table<Item, string>;
  transfers!: Table<Transfer, string>;
  transfer_items!: Table<TransferItem, string>;

  constructor() {
    super('BodegaAppDB');

    this.version(1).stores({
      items: 'id, codigo, nombre, tipo, unit_mode, updated_at, is_deleted',
      transfers: 'id, type, person, area, timestamp, updated_at, is_deleted',
      transfer_items: 'id, transfer_id, item_id, unit_mode, updated_at, is_deleted',
    });
  }
}

export const db = new BodegaDB();

/**
 * Calcula el stock dinámico de todos los ítems activos:
 * sum(ENTRADA) - sum(SALIDA), excluyendo transfers o transfer_items con is_deleted === true.
 */
export function computeStockMap(
  items: Item[],
  transfers: Transfer[],
  transferItems: TransferItem[]
): Map<string, ItemStockInfo> {
  const activeTransferTypes = new Map<string, 'ENTRADA' | 'SALIDA'>();
  for (const t of transfers) {
    if (!t.is_deleted) {
      activeTransferTypes.set(t.id, t.type);
    }
  }

  const netByItem = new Map<string, number>();

  for (const ti of transferItems) {
    if (ti.is_deleted) continue;
    const transferType = activeTransferTypes.get(ti.transfer_id);
    if (!transferType) continue;

    const current = netByItem.get(ti.item_id) ?? 0;
    const delta = transferType === 'ENTRADA' ? ti.quantity : -ti.quantity;
    netByItem.set(ti.item_id, current + delta);
  }

  const result = new Map<string, ItemStockInfo>();
  for (const item of items) {
    if (item.is_deleted) continue;
    const stock = netByItem.get(item.id) ?? 0;
    const hasConversion =
      item.unit_mode === 'FARDO' &&
      item.units_per_bale !== null &&
      item.units_per_bale > 0;

    const minStock = getEffectiveMinStock(item.min_stock);
    result.set(item.id, {
      item,
      stock,
      totalUnits: hasConversion ? stock * (item.units_per_bale as number) : null,
      isLowStock: stock <= minStock,
    });
  }

  return result;
}

/**
 * Consulta directa del stock actual de un único ítem desde IndexedDB.
 */
export async function getItemStockInfo(itemId: string): Promise<ItemStockInfo | null> {
  const item = await db.items.get(itemId);
  if (!item || item.is_deleted) return null;

  const lines = await db.transfer_items.where('item_id').equals(itemId).toArray();
  const activeLines = lines.filter((l) => !l.is_deleted);
  const transferIds = [...new Set(activeLines.map((l) => l.transfer_id))];
  const transfers = await db.transfers.bulkGet(transferIds);

  const validTransfers = transfers.filter((t): t is Transfer => Boolean(t));
  const map = computeStockMap([item], validTransfers, activeLines);
  return map.get(item.id) ?? null;
}

/**
 * Verifica si un código ya está en uso por otro ítem activo.
 * Si el código está vacío, retorna false (no valida unicidad para ítems sin código).
 */
export async function isCodigoTaken(codigo: string, excludeId?: string): Promise<boolean> {
  const normalized = codigo.trim().toLowerCase();
  if (!normalized) return false;
  const matches = await db.items
    .filter((i) => !i.is_deleted && i.codigo.trim().toLowerCase() === normalized)
    .toArray();
  return matches.some((m) => m.id !== excludeId);
}

/**
 * Borrado lógico en cascada al anular un producto:
 * a) Marca el ítem en `items` con is_deleted: true.
 * b) Marca todas sus líneas activas en `transfer_items` con is_deleted: true.
 * c) Si algún `transfer` afectado queda sin líneas activas, también lo marca como is_deleted: true.
 */
export async function softDeleteItem(itemId: string): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', db.items, db.transfers, db.transfer_items, async () => {
    await db.items.update(itemId, { is_deleted: true, updated_at: now });

    const lines = await db.transfer_items.where('item_id').equals(itemId).toArray();
    const activeLines = lines.filter((l) => !l.is_deleted);
    if (activeLines.length === 0) return;

    const affectedTransferIds = new Set<string>();
    for (const line of activeLines) {
      await db.transfer_items.update(line.id, { is_deleted: true, updated_at: now });
      affectedTransferIds.add(line.transfer_id);
    }

    for (const transferId of affectedTransferIds) {
      const siblingLines = await db.transfer_items
        .where('transfer_id')
        .equals(transferId)
        .toArray();
      const hasActiveSiblings = siblingLines.some((l) => !l.is_deleted);
      if (!hasActiveSiblings) {
        await db.transfers.update(transferId, { is_deleted: true, updated_at: now });
      }
    }
  });
}

/**
 * Vacía ÚNICAMENTE el IndexedDB local de este dispositivo (sin borrado lógico ni
 * propagación a otros dispositivos). Usado por "Borrar datos de este dispositivo".
 */
export async function clearLocalDeviceData(): Promise<void> {
  await db.transaction('rw', db.items, db.transfers, db.transfer_items, async () => {
    await db.items.clear();
    await db.transfers.clear();
    await db.transfer_items.clear();
  });
}
