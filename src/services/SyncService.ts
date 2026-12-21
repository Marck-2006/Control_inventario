import { db, generateId } from '../db/db';
import type {
  BaseEntity,
  Item,
  SyncDeltaPayload,
  SyncMergeResult,
  Transfer,
  TransferItem,
} from '../types';
import type { Table } from 'dexie';

const SCHEMA_VERSION = 1;
const DEVICE_ID_KEY = 'bodega_device_id';
const LAST_SYNC_KEY = 'bodega_last_sync_ts';

/**
 * Interfaz desacoplada para conectar en el futuro un canal P2P/Relay
 * sin base de datos en la nube (ej. WebRTC/PeerJS o MQTT con cifrado E2E).
 */
export interface SyncTransport {
  readonly name: string;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  sendDelta(payload: SyncDeltaPayload): Promise<void>;
  onDeltaReceived(handler: (payload: SyncDeltaPayload) => Promise<void>): () => void;
}

export function getOrCreateDeviceId(): string {
  const existing = localStorage.getItem(DEVICE_ID_KEY);
  if (existing) return existing;
  const id = generateId();
  localStorage.setItem(DEVICE_ID_KEY, id);
  return id;
}

export function getLastSyncTimestamp(): number {
  const raw = localStorage.getItem(LAST_SYNC_KEY);
  const parsed = raw ? Number(raw) : 0;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function setLastSyncTimestamp(ts: number): void {
  localStorage.setItem(LAST_SYNC_KEY, String(ts));
}

interface TableMergeStats {
  inserted: number;
  updated: number;
  skipped: number;
}

/**
 * Fusión genérica Last-Write-Wins (LWW) por `updated_at`.
 * - Si el UUID no existe localmente -> insertar.
 * - Si el registro entrante tiene updated_at > local.updated_at -> reemplazar.
 * - Si el local es igual o más reciente -> omitir (evita sobreescrituras viejas).
 */
async function mergeTableLWW<T extends BaseEntity>(
  table: Table<T, string>,
  incoming: T[]
): Promise<TableMergeStats> {
  const stats: TableMergeStats = { inserted: 0, updated: 0, skipped: 0 };
  if (incoming.length === 0) return stats;

  const ids = incoming.map((r) => r.id);
  const existingList = await table.bulkGet(ids);
  const existingMap = new Map<string, T>();

  for (let i = 0; i < ids.length; i++) {
    const existing = existingList[i];
    if (existing) {
      existingMap.set(ids[i], existing);
    }
  }

  const toPut: T[] = [];

  for (const record of incoming) {
    if (!record || typeof record.id !== 'string' || typeof record.updated_at !== 'number') {
      stats.skipped++;
      continue;
    }

    const local = existingMap.get(record.id);
    if (!local) {
      toPut.push(record);
      stats.inserted++;
    } else if (record.updated_at > local.updated_at) {
      toPut.push(record);
      stats.updated++;
    } else {
      stats.skipped++;
    }
  }

  if (toPut.length > 0) {
    await table.bulkPut(toPut);
  }

  return stats;
}

export class SyncService {
  private transport: SyncTransport | null = null;
  private unsubscribeTransport: (() => void) | null = null;

  /**
   * Exporta en JSON todos los registros (incluyendo borrados lógicos con is_deleted: true)
   * cuyo updated_at sea estrictamente mayor a sinceTimestamp.
   */
  async exportDelta(sinceTimestamp = 0): Promise<SyncDeltaPayload> {
    const [items, transfers, transfer_items] = await Promise.all([
      db.items.where('updated_at').above(sinceTimestamp).toArray(),
      db.transfers.where('updated_at').above(sinceTimestamp).toArray(),
      db.transfer_items.where('updated_at').above(sinceTimestamp).toArray(),
    ]);

    return {
      schemaVersion: SCHEMA_VERSION,
      exportedAt: Date.now(),
      sinceTimestamp,
      deviceId: getOrCreateDeviceId(),
      items,
      transfers,
      transfer_items,
    };
  }

  /**
   * Fusiona un delta entrante dentro de IndexedDB usando estrategia LWW por `updated_at`.
   * Garantiza cero duplicados por UUID y respeta los borrados lógicos.
   */
  async mergeDelta(payload: SyncDeltaPayload): Promise<SyncMergeResult> {
    const itemsIncoming: Item[] = Array.isArray(payload.items) ? payload.items : [];
    const transfersIncoming: Transfer[] = Array.isArray(payload.transfers)
      ? payload.transfers
      : [];
    const transferItemsIncoming: TransferItem[] = Array.isArray(payload.transfer_items)
      ? payload.transfer_items
      : [];

    const result = await db.transaction(
      'rw',
      db.items,
      db.transfers,
      db.transfer_items,
      async () => {
        const items = await mergeTableLWW(db.items, itemsIncoming);
        const transfers = await mergeTableLWW(db.transfers, transfersIncoming);
        const transfer_items = await mergeTableLWW(
          db.transfer_items,
          transferItemsIncoming
        );

        const totalApplied =
          items.inserted +
          items.updated +
          transfers.inserted +
          transfers.updated +
          transfer_items.inserted +
          transfer_items.updated;

        return { items, transfers, transfer_items, totalApplied };
      }
    );

    if (typeof payload.exportedAt === 'number' && payload.exportedAt > 0) {
      const currentLast = getLastSyncTimestamp();
      if (payload.exportedAt > currentLast) {
        setLastSyncTimestamp(payload.exportedAt);
      }
    }

    return result;
  }

  /**
   * Conecta opcionalmente un transporte P2P/Relay en el futuro.
   */
  async attachTransport(transport: SyncTransport): Promise<void> {
    this.detachTransport();
    this.transport = transport;
    await transport.connect();
    this.unsubscribeTransport = transport.onDeltaReceived(async (delta) => {
      await this.mergeDelta(delta);
    });
  }

  detachTransport(): void {
    if (this.unsubscribeTransport) {
      this.unsubscribeTransport();
      this.unsubscribeTransport = null;
    }
    if (this.transport) {
      void this.transport.disconnect();
      this.transport = null;
    }
  }
}

export const syncService = new SyncService();
