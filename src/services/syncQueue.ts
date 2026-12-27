export type SyncQueueOp =
  | 'upsert_item'
  | 'delete_item'
  | 'upsert_movement'
  | 'delete_movement';

export interface SyncQueueEntry {
  op: SyncQueueOp;
  entityId: string;
  entityKind: 'item' | 'movement';
  payload: Record<string, unknown>;
  /** Si existe una imagen pendiente en DataURL/Base64 para comprimir a WebP y subir */
  pendingImageDataUrl?: string | null;
  updatedAt: number;
}

const STORAGE_KEY = 'syncQueue';

type QueueListener = (count: number) => void;
const listeners = new Set<QueueListener>();

function emit(count: number): void {
  listeners.forEach((fn) => fn(count));
}

export function getSyncQueue(): SyncQueueEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SyncQueueEntry[]) : [];
  } catch {
    return [];
  }
}

function saveSyncQueue(queue: SyncQueueEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(queue));
  } catch (err) {
    console.warn('[SyncQueue] No se pudo guardar la cola en localStorage:', err);
  }
  emit(queue.length);
}

export function getSyncQueueCount(): number {
  return getSyncQueue().length;
}

export function subscribeSyncQueue(listener: QueueListener): () => void {
  listeners.add(listener);
  listener(getSyncQueueCount());
  return () => listeners.delete(listener);
}

/**
 * Agrega o actualiza una operación en la cola offline (`syncQueue`).
 * Evita duplicados: si ya existe una entrada para el mismo `entityId` + `entityKind`,
 * la reemplaza con la versión más reciente.
 */
export function enqueueSyncOperation(entry: SyncQueueEntry): void {
  const queue = getSyncQueue();
  const idx = queue.findIndex(
    (q) => q.entityId === entry.entityId && q.entityKind === entry.entityKind
  );
  if (idx >= 0) {
    queue[idx] = {
      ...entry,
      pendingImageDataUrl:
        entry.pendingImageDataUrl ?? queue[idx].pendingImageDataUrl ?? null,
    };
  } else {
    queue.push(entry);
  }
  saveSyncQueue(queue);
}

/**
 * Elimina de la cola únicamente la operación que ya fue confirmada por Supabase.
 */
export function removeFromSyncQueue(
  entityKind: 'item' | 'movement',
  entityId: string,
  expectedUpdatedAt?: number
): void {
  const queue = getSyncQueue();
  const next = queue.filter((q) => {
    if (q.entityKind !== entityKind || q.entityId !== entityId) return true;
    // Si el usuario volvió a editar mientras se subía, conservar la versión más nueva
    if (expectedUpdatedAt !== undefined && q.updatedAt > expectedUpdatedAt) return true;
    return false;
  });
  if (next.length !== queue.length) {
    saveSyncQueue(next);
  }
}
