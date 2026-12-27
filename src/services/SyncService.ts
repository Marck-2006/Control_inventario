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
import { getSyncQueueCount, subscribeSyncQueue } from './syncQueue';

const SCHEMA_VERSION = 1;
const DEVICE_ID_KEY = 'bodega_device_id';
const LAST_SYNC_KEY = 'bodega_last_sync_ts';
const LOCAL_BC_NAME = 'bodegaapp_local_sync';

export type SyncConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'syncing'
  | 'error';

export interface SyncStatusState {
  status: SyncConnectionStatus;
  peerCount: number;
  pendingCount: number;
  role: 'hub' | 'peer' | null;
  lastSyncedAt: number | null;
  lastError: string | null;
}

type SyncStatusListener = (state: SyncStatusState) => void;

/**
 * Interfaz desacoplada para conectar un canal P2P/Relay
 * sin base de datos en la nube (ej. WebRTC/PeerJS o MQTT con cifrado E2E).
 */
export interface SyncTransport {
  readonly name: string;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  sendDelta(payload: SyncDeltaPayload): Promise<void>;
  onDeltaReceived(handler: (payload: SyncDeltaPayload) => Promise<void>): () => void;
  onStatusChange?(
    handler: (snap: {
      status: 'disconnected' | 'connecting' | 'connected' | 'error';
      role: 'hub' | 'peer' | null;
      peerCount: number;
      lastError: string | null;
    }) => void
  ): () => void;
  onPeerReady?(
    handler: (sendFullState: (payload: SyncDeltaPayload) => Promise<void>) => Promise<void>
  ): () => void;
  flushAndPull?(): Promise<void>;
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
  private unsubscribeStatus: (() => void) | null = null;
  private unsubscribePeerReady: (() => void) | null = null;
  private unsubscribeQueue: (() => void) | null = null;
  private localChannel: BroadcastChannel | null = null;
  private broadcastTimer: number | null = null;
  private lastBroadcastAt = 0;
  private listeners = new Set<SyncStatusListener>();

  private state: SyncStatusState = {
    status: 'disconnected',
    peerCount: 0,
    pendingCount: getSyncQueueCount(),
    role: null,
    lastSyncedAt: getLastSyncTimestamp() || null,
    lastError: null,
  };

  subscribe(listener: SyncStatusListener): () => void {
    this.listeners.add(listener);
    listener({ ...this.state });
    return () => this.listeners.delete(listener);
  }

  getStatus(): SyncStatusState {
    return { ...this.state };
  }

  private setState(partial: Partial<SyncStatusState>): void {
    this.state = { ...this.state, ...partial };
    this.listeners.forEach((l) => l({ ...this.state }));
  }

  /**
   * Exporta en JSON todos los registros (incluyendo borrados lógicos con is_deleted: true)
   * cuyo updated_at sea estrictamente mayor a sinceTimestamp.
   */
  async exportDelta(sinceTimestamp = 0): Promise<SyncDeltaPayload> {
    const [items, transfers, transfer_items] = await Promise.all([
      sinceTimestamp <= 0
        ? db.items.toArray()
        : db.items.where('updated_at').above(sinceTimestamp).toArray(),
      sinceTimestamp <= 0
        ? db.transfers.toArray()
        : db.transfers.where('updated_at').above(sinceTimestamp).toArray(),
      sinceTimestamp <= 0
        ? db.transfer_items.toArray()
        : db.transfer_items.where('updated_at').above(sinceTimestamp).toArray(),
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

    const prevStatus = this.state.status;
    if (prevStatus === 'connected') {
      this.setState({ status: 'syncing' });
    }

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

    const now = Date.now();
    if (typeof payload.exportedAt === 'number' && payload.exportedAt > 0) {
      const currentLast = getLastSyncTimestamp();
      if (payload.exportedAt > currentLast) {
        setLastSyncTimestamp(payload.exportedAt);
      }
    }

    console.info(
      `[BodegaSync] Merge completado (+${result.totalApplied} cambios): items(${result.items.inserted}i/${result.items.updated}u/${result.items.skipped}s), transfers(${result.transfers.inserted}i/${result.transfers.updated}u/${result.transfers.skipped}s), lines(${result.transfer_items.inserted}i/${result.transfer_items.updated}u/${result.transfer_items.skipped}s)`
    );

    this.setState({
      status: prevStatus === 'syncing' ? 'connected' : prevStatus,
      lastSyncedAt: now,
    });

    return result;
  }

  /**
   * Dispara explícitamente el envío de cambios locales hacia todos los peers conectados
   * y otras pestañas del mismo navegador (BroadcastChannel).
   */
  notifyLocalChange(): void {
    if (this.broadcastTimer !== null) {
      window.clearTimeout(this.broadcastTimer);
    }
    this.broadcastTimer = window.setTimeout(() => {
      this.broadcastTimer = null;
      void this.flushLocalDelta();
    }, 150);
  }

  private async flushLocalDelta(): Promise<void> {
    const since = this.lastBroadcastAt > 1000 ? this.lastBroadcastAt - 1000 : 0;
    const payload = await this.exportDelta(since);
    this.lastBroadcastAt = payload.exportedAt;

    if (
      payload.items.length === 0 &&
      payload.transfers.length === 0 &&
      payload.transfer_items.length === 0
    ) {
      return;
    }

    if (this.localChannel) {
      try {
        this.localChannel.postMessage(payload);
      } catch (err) {
        console.warn('[BodegaSync] Error en BroadcastChannel:', err);
      }
    }

    if (this.transport) {
      await this.transport.sendDelta(payload);
    }
  }

  /**
   * Fuerza una sincronización completa del estado local hacia todos los peers conectados.
   */
  async syncNow(): Promise<void> {
    const prevStatus = this.state.status;
    this.setState({ status: 'syncing' });
    try {
      // Si hay un flush pendiente en la cola offline, vaciarlo primero antes de descargar
      if (this.transport?.flushAndPull) {
        await this.transport.flushAndPull();
      } else {
        const fullPayload = await this.exportDelta(0);
        this.lastBroadcastAt = fullPayload.exportedAt;

        if (this.localChannel) {
          this.localChannel.postMessage(fullPayload);
        }
        if (this.transport) {
          await this.transport.sendDelta(fullPayload);
        }
      }
      this.setState({
        status: navigator.onLine
          ? prevStatus === 'error'
            ? 'error'
            : 'connected'
          : 'disconnected',
        pendingCount: getSyncQueueCount(),
        lastSyncedAt: Date.now(),
      });
      console.info('[BodegaSync] Sincronización completa ejecutada.');
    } catch (err) {
      console.warn('[BodegaSync] Error en syncNow:', err);
      this.setState({
        status: 'error',
        pendingCount: getSyncQueueCount(),
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Conecta el transporte P2P y BroadcastChannel local para pestañas del mismo dispositivo.
   */
  async attachTransport(transport: SyncTransport): Promise<void> {
    this.detachTransport();
    this.transport = transport;

    // Canal local para múltiples pestañas del mismo navegador
    if (typeof BroadcastChannel !== 'undefined') {
      this.localChannel = new BroadcastChannel(LOCAL_BC_NAME);
      this.localChannel.onmessage = (event) => {
        const payload = event.data as SyncDeltaPayload;
        if (!payload || payload.deviceId === getOrCreateDeviceId()) {
          // Igual permitir merge si es otra pestaña con el mismo deviceId
          if (!payload) return;
        }
        void this.mergeDelta(payload);
      };
    }

    if (transport.onStatusChange) {
      this.unsubscribeStatus = transport.onStatusChange((snap) => {
        this.setState({
          status: snap.status,
          role: snap.role,
          peerCount: snap.peerCount,
          lastError: snap.lastError,
        });
      });
    }

    if (transport.onPeerReady) {
      this.unsubscribePeerReady = transport.onPeerReady(async (sendFullState) => {
        console.info('[BodegaSync] Peer listo: enviando estado completo local...');
        const full = await this.exportDelta(0);
        this.lastBroadcastAt = full.exportedAt;
        await sendFullState(full);
      });
    }

    this.unsubscribeQueue = subscribeSyncQueue((pendingCount) => {
      this.setState({ pendingCount });
    });

    this.unsubscribeTransport = transport.onDeltaReceived(async (delta) => {
      await this.mergeDelta(delta);
    });

    await transport.connect();
  }

  detachTransport(): void {
    if (this.broadcastTimer !== null) {
      window.clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    if (this.localChannel) {
      this.localChannel.close();
      this.localChannel = null;
    }
    if (this.unsubscribeStatus) {
      this.unsubscribeStatus();
      this.unsubscribeStatus = null;
    }
    if (this.unsubscribePeerReady) {
      this.unsubscribePeerReady();
      this.unsubscribePeerReady = null;
    }
    if (this.unsubscribeQueue) {
      this.unsubscribeQueue();
      this.unsubscribeQueue = null;
    }
    if (this.unsubscribeTransport) {
      this.unsubscribeTransport();
      this.unsubscribeTransport = null;
    }
    if (this.transport) {
      void this.transport.disconnect();
      this.transport = null;
    }
    this.setState({ status: 'disconnected', peerCount: 0, role: null });
  }
}

export const syncService = new SyncService();
