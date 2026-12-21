export type UnitMode = 'UNIDAD' | 'FARDO';
export type TransferType = 'ENTRADA' | 'SALIDA';
export type Language = 'es' | 'zh';
export type Theme = 'light' | 'dark';

/**
 * Campos base obligatorios en todas las tablas para
 * sincronización P2P (Last-Write-Wins + borrado lógico).
 */
export interface BaseEntity {
  id: string;          // UUID v4 (crypto.randomUUID())
  created_at: number;  // Unix timestamp en ms
  updated_at: number;  // Unix timestamp en ms
  is_deleted: boolean; // Borrado lógico; nunca DELETE físico
}

/**
 * Catálogo de productos (SIN columna estática stock_actual).
 */
export interface Item extends BaseEntity {
  codigo: string;                // Opcional ("" si no tiene código); único entre ítems activos si se indica
  nombre: string;
  tipo: string;                  // Categoría
  unit_mode: UnitMode;           // "UNIDAD" | "FARDO"
  units_per_bale: number | null; // Opcional cuando unit_mode === "FARDO"
  min_stock: number;             // Umbral de alerta roja (stock <= min_stock)
  images: string[];              // Array libre de base64 WebP/JPEG (máx 500px)
}

/**
 * Encabezado de movimiento (Entrada / Salida multi-código).
 */
export interface Transfer extends BaseEntity {
  type: TransferType;
  person: string;    // Quien retira o entrega (ej. "Marck", "Marta")
  area?: string;     // Opcional (ej. "Tops")
  detail?: string;   // Notas opcionales
  timestamp: number; // Fecha y hora automática de la operación
}

/**
 * Detalle de cada código incluido en un Transfer.
 */
export interface TransferItem extends BaseEntity {
  transfer_id: string; // FK -> transfers.id
  item_id: string;     // FK -> items.id
  quantity: number;
  unit_mode: UnitMode;
}

/**
 * Resultado calculado dinámicamente del stock de un producto.
 */
export interface ItemStockInfo {
  item: Item;
  /** Cantidad neta en la unidad principal del ítem (unidades o fardos) */
  stock: number;
  /**
   * Total equivalente en unidades cuando unit_mode === 'FARDO'
   * y units_per_bale está definido (> 0). En otro caso null.
   */
  totalUnits: number | null;
  isLowStock: boolean;
}

/**
 * Payload de sincronización delta para P2P / Relay sin nube.
 */
export interface SyncDeltaPayload {
  schemaVersion: number;
  exportedAt: number;
  sinceTimestamp: number;
  deviceId: string;
  items: Item[];
  transfers: Transfer[];
  transfer_items: TransferItem[];
}

/**
 * Resultado de una fusión Last-Write-Wins (mergeDelta).
 */
export interface SyncMergeResult {
  items: { inserted: number; updated: number; skipped: number };
  transfers: { inserted: number; updated: number; skipped: number };
  transfer_items: { inserted: number; updated: number; skipped: number };
  totalApplied: number;
}

/**
 * Filtros compartidos para Historial, Resumen por Persona y Exportación.
 */
export interface MovementFilter {
  startDate?: number | null;
  endDate?: number | null;
  type?: TransferType | 'ALL';
  person?: string;
  itemId?: string;
  search?: string;
}

/**
 * Fila de resumen acumulado por código (Reporte por Persona / Exportación).
 */
export interface SummaryByCodeRow {
  item_id: string;
  codigo: string;
  nombre: string;
  unit_mode: UnitMode;
  units_per_bale: number | null;
  total_quantity: number;
  total_equivalent_units: number | null;
}

/**
 * Sumatoria total separando unidades, fardos con conversión y fardos sin conversión.
 */
export interface SummaryTotals {
  totalCodes: number;
  subtotalUnits: number;
  subtotalBalesWithConv: number;
  subtotalBalesNoConv: number;
  totalBales: number;
  /** Suma de unidades directas + equivalencia de fardos que tienen units_per_bale */
  totalEquivalentUnits: number;
}
