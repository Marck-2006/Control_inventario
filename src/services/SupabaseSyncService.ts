import type { RealtimeChannel } from '@supabase/supabase-js';
import {
  computeStockMap,
  db,
  getEffectiveMinStock,
} from '../db/db';
import { PRODUCT_IMAGES_BUCKET, supabase } from '../lib/supabase';
import type {
  Item,
  SyncDeltaPayload,
  Transfer,
  TransferItem,
  TransferType,
} from '../types';
import type { SyncTransport } from './SyncService';

export interface SupabaseStatusSnapshot {
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  role: 'hub' | 'peer' | null;
  peerCount: number;
  lastError: string | null;
}

export interface MigrationResult {
  itemsUploaded: number;
  movementsUploaded: number;
  imagesUploaded: number;
  errors: string[];
}

interface SupabaseItemRow {
  id: string;
  code: string | null;
  name: string;
  type: string | null;
  quantity: number | null;
  min_stock: number | null;
  image_url: string | null;
  updated_at: string | null;
}

interface SupabaseMovementRow {
  id: string;
  item_id: string;
  movement_type: string;
  quantity: number;
  person: string | null;
  note: string | null;
  created_at: string | null;
}

type StatusHandler = (snap: SupabaseStatusSnapshot) => void;
type DeltaHandler = (payload: SyncDeltaPayload) => Promise<void>;

/**
 * Comprime una imagen (DataURL / Base64) en el navegador usando <canvas>
 * a formato image/webp (máx 600px de ancho, calidad 0.68) y retorna un Blob.
 */
async function compressDataUrlToWebpBlob(dataUrl: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const maxWidth = 600;
      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;

      if (width > maxWidth) {
        height = Math.round((height * maxWidth) / width);
        width = maxWidth;
      }

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, width);
      canvas.height = Math.max(1, height);

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('No se pudo inicializar Canvas 2D'));
        return;
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('No se pudo generar el blob WebP'));
        },
        'image/webp',
        0.68
      );
    };
    img.onerror = () => reject(new Error('Error cargando imagen para compresión'));
    img.src = dataUrl;
  });
}

/**
 * Si la imagen ya es una URL remota (http/https), la devuelve sin volver a subir.
 * Si es Base64/DataURL, la comprime a WebP y la sube al bucket público `product-images`.
 */
async function ensureRemoteImageUrl(
  itemId: string,
  imageRef: string | undefined | null
): Promise<{ url: string | null; uploaded: boolean }> {
  if (!imageRef || !imageRef.trim()) {
    return { url: null, uploaded: false };
  }
  const trimmed = imageRef.trim();
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return { url: trimmed, uploaded: false };
  }
  if (!trimmed.startsWith('data:image/')) {
    return { url: null, uploaded: false };
  }

  const blob = await compressDataUrlToWebpBlob(trimmed);
  const path = `items/${itemId}.webp`;

  const { error: uploadError } = await supabase.storage
    .from(PRODUCT_IMAGES_BUCKET)
    .upload(path, blob, {
      contentType: 'image/webp',
      upsert: true,
      cacheControl: '3600',
    });

  if (uploadError) {
    throw new Error(`Storage (${itemId}): ${uploadError.message}`);
  }

  const { data } = supabase.storage.from(PRODUCT_IMAGES_BUCKET).getPublicUrl(path);
  return { url: data.publicUrl, uploaded: true };
}

function encodeMovementNote(area?: string, detail?: string): string | null {
  const cleanArea = area?.trim() ?? '';
  const cleanDetail = detail?.trim() ?? '';
  if (cleanArea && cleanDetail) return `[${cleanArea}] ${cleanDetail}`;
  if (cleanArea) return `[${cleanArea}]`;
  if (cleanDetail) return cleanDetail;
  return null;
}

function decodeMovementNote(note: string | null | undefined): {
  area?: string;
  detail?: string;
} {
  if (!note || !note.trim()) return {};
  const trimmed = note.trim();
  const match = /^\[([^\]]+)\]\s*(.*)$/.exec(trimmed);
  if (match) {
    return {
      area: match[1].trim() || undefined,
      detail: match[2].trim() || undefined,
    };
  }
  return { detail: trimmed };
}

function toIso(ts: number | undefined | null): string {
  const ms = typeof ts === 'number' && Number.isFinite(ts) && ts > 0 ? ts : Date.now();
  return new Date(ms).toISOString();
}

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso) return Date.now();
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : Date.now();
}

/**
 * Transporte y servicio de sincronización con Supabase + Realtime.
 * Mantiene Dexie (IndexedDB) como caché offline-first.
 */
export class SupabaseRealtimeTransport implements SyncTransport {
  readonly name = 'Supabase-Realtime';

  private channel: RealtimeChannel | null = null;
  private status: SupabaseStatusSnapshot['status'] = 'disconnected';
  private lastError: string | null = null;
  private statusHandlers = new Set<StatusHandler>();
  private deltaHandlers = new Set<DeltaHandler>();
  private destroyed = false;

  onStatusChange(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    handler(this.getSnapshot());
    return () => this.statusHandlers.delete(handler);
  }

  onDeltaReceived(handler: DeltaHandler): () => void {
    this.deltaHandlers.add(handler);
    return () => this.deltaHandlers.delete(handler);
  }

  getSnapshot(): SupabaseStatusSnapshot {
    return {
      status: this.status,
      role: 'peer',
      peerCount: this.status === 'connected' ? 1 : 0,
      lastError: this.lastError,
    };
  }

  private emitStatus(): void {
    const snap = this.getSnapshot();
    this.statusHandlers.forEach((h) => h(snap));
  }

  async connect(): Promise<void> {
    this.destroyed = false;
    this.status = 'connecting';
    this.lastError = null;
    this.emitStatus();

    // 1. Descargar estado actual desde Supabase al conectar
    await this.pullAllFromSupabase();

    // 2. Suscribirse a cambios en tiempo real en `items` y `movements`
    if (this.destroyed) return;
    if (this.channel) {
      await supabase.removeChannel(this.channel);
      this.channel = null;
    }

    const channel = supabase
      .channel('bodega-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'items' },
        (payload) => {
          void this.handleItemChange(
            payload.eventType,
            payload.new as SupabaseItemRow | undefined,
            payload.old as Partial<SupabaseItemRow> | undefined
          );
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'movements' },
        (payload) => {
          void this.handleMovementChange(
            payload.eventType,
            payload.new as SupabaseMovementRow | undefined,
            payload.old as Partial<SupabaseMovementRow> | undefined
          );
        }
      )
      .subscribe((status, err) => {
        if (this.destroyed) return;
        if (status === 'SUBSCRIBED') {
          this.status = 'connected';
          this.lastError = null;
          console.info('[SupabaseSync] Realtime conectado (items & movements).');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          this.status = 'error';
          this.lastError = err?.message || `Realtime status: ${status}`;
          console.warn('[SupabaseSync] Error Realtime:', this.lastError);
        } else if (status === 'CLOSED') {
          this.status = 'disconnected';
        }
        this.emitStatus();
      });

    this.channel = channel;
  }

  async disconnect(): Promise<void> {
    this.destroyed = true;
    if (this.channel) {
      await supabase.removeChannel(this.channel);
      this.channel = null;
    }
    this.status = 'disconnected';
    this.emitStatus();
  }

  async pullAllFromSupabase(): Promise<void> {
    try {
      const [itemsRes, movsRes] = await Promise.all([
        supabase.from('items').select('*'),
        supabase.from('movements').select('*'),
      ]);

      if (itemsRes.error) throw itemsRes.error;
      if (movsRes.error) throw movsRes.error;

      const remoteItems = (itemsRes.data ?? []) as SupabaseItemRow[];
      const remoteMovs = (movsRes.data ?? []) as SupabaseMovementRow[];

      const mappedItems: Item[] = [];
      for (const row of remoteItems) {
        const existing = await db.items.get(row.id);
        const updatedAt = parseIsoMs(row.updated_at);
        const images = row.image_url
          ? [row.image_url, ...(existing?.images ?? []).slice(1)]
          : existing?.images ?? [];

        mappedItems.push({
          id: row.id,
          codigo: row.code ?? '',
          nombre: row.name,
          tipo: row.type ?? '',
          unit_mode: existing?.unit_mode ?? 'UNIDAD',
          units_per_bale: existing?.units_per_bale ?? null,
          min_stock: getEffectiveMinStock(row.min_stock),
          images,
          created_at: existing?.created_at ?? updatedAt,
          updated_at: updatedAt,
          is_deleted: false,
        });
      }

      const mappedTransfers: Transfer[] = [];
      const mappedLines: TransferItem[] = [];

      for (const row of remoteMovs) {
        const createdAt = parseIsoMs(row.created_at);
        const movementType: TransferType =
          row.movement_type?.toUpperCase() === 'ENTRADA' ? 'ENTRADA' : 'SALIDA';
        const { area, detail } = decodeMovementNote(row.note);
        const existingLine = await db.transfer_items.get(row.id);
        const transferId = existingLine?.transfer_id ?? `tr_${row.id}`;

        mappedTransfers.push({
          id: transferId,
          type: movementType,
          person: row.person ?? 'Sistema',
          area,
          detail,
          timestamp: createdAt,
          created_at: createdAt,
          updated_at: createdAt,
          is_deleted: false,
        });

        mappedLines.push({
          id: row.id,
          transfer_id: transferId,
          item_id: row.item_id,
          quantity: Number(row.quantity) || 0,
          unit_mode: existingLine?.unit_mode ?? 'UNIDAD',
          created_at: createdAt,
          updated_at: createdAt,
          is_deleted: false,
        });
      }

      if (mappedItems.length > 0 || mappedTransfers.length > 0 || mappedLines.length > 0) {
        const payload: SyncDeltaPayload = {
          schemaVersion: 1,
          exportedAt: Date.now(),
          sinceTimestamp: 0,
          deviceId: 'supabase',
          items: mappedItems,
          transfers: mappedTransfers,
          transfer_items: mappedLines,
        };
        for (const h of this.deltaHandlers) {
          await h(payload);
        }
      }

      this.status = 'connected';
      this.lastError = null;
      this.emitStatus();
      console.info(
        `[SupabaseSync] Descarga inicial: ${remoteItems.length} ítems, ${remoteMovs.length} movimientos.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.status = navigator.onLine ? 'error' : 'disconnected';
      this.lastError = msg;
      this.emitStatus();
      console.warn('[SupabaseSync] Error descargando de Supabase:', msg);
    }
  }

  private async handleItemChange(
    eventType: string,
    newRow?: SupabaseItemRow,
    oldRow?: Partial<SupabaseItemRow>
  ): Promise<void> {
    if (eventType === 'DELETE' && oldRow?.id) {
      await db.items.update(oldRow.id, { is_deleted: true, updated_at: Date.now() });
      return;
    }
    if (!newRow?.id) return;

    const existing = await db.items.get(newRow.id);
    const updatedAt = parseIsoMs(newRow.updated_at);
    const images = newRow.image_url
      ? [newRow.image_url, ...(existing?.images ?? []).slice(1)]
      : existing?.images ?? [];

    const item: Item = {
      id: newRow.id,
      codigo: newRow.code ?? '',
      nombre: newRow.name,
      tipo: newRow.type ?? '',
      unit_mode: existing?.unit_mode ?? 'UNIDAD',
      units_per_bale: existing?.units_per_bale ?? null,
      min_stock: getEffectiveMinStock(newRow.min_stock),
      images,
      created_at: existing?.created_at ?? updatedAt,
      updated_at: updatedAt,
      is_deleted: false,
    };

    for (const h of this.deltaHandlers) {
      await h({
        schemaVersion: 1,
        exportedAt: Date.now(),
        sinceTimestamp: 0,
        deviceId: 'supabase-rt',
        items: [item],
        transfers: [],
        transfer_items: [],
      });
    }
  }

  private async handleMovementChange(
    eventType: string,
    newRow?: SupabaseMovementRow,
    oldRow?: Partial<SupabaseMovementRow>
  ): Promise<void> {
    if (eventType === 'DELETE' && oldRow?.id) {
      await db.transfer_items.update(oldRow.id, {
        is_deleted: true,
        updated_at: Date.now(),
      });
      return;
    }
    if (!newRow?.id) return;

    const createdAt = parseIsoMs(newRow.created_at);
    const movementType: TransferType =
      newRow.movement_type?.toUpperCase() === 'ENTRADA' ? 'ENTRADA' : 'SALIDA';
    const { area, detail } = decodeMovementNote(newRow.note);
    const existingLine = await db.transfer_items.get(newRow.id);
    const transferId = existingLine?.transfer_id ?? `tr_${newRow.id}`;

    const transfer: Transfer = {
      id: transferId,
      type: movementType,
      person: newRow.person ?? 'Sistema',
      area,
      detail,
      timestamp: createdAt,
      created_at: createdAt,
      updated_at: createdAt,
      is_deleted: false,
    };

    const line: TransferItem = {
      id: newRow.id,
      transfer_id: transferId,
      item_id: newRow.item_id,
      quantity: Number(newRow.quantity) || 0,
      unit_mode: existingLine?.unit_mode ?? 'UNIDAD',
      created_at: createdAt,
      updated_at: createdAt,
      is_deleted: false,
    };

    for (const h of this.deltaHandlers) {
      await h({
        schemaVersion: 1,
        exportedAt: Date.now(),
        sinceTimestamp: 0,
        deviceId: 'supabase-rt',
        items: [],
        transfers: [transfer],
        transfer_items: [line],
      });
    }
  }

  async sendDelta(payload: SyncDeltaPayload): Promise<void> {
    if (!navigator.onLine) {
      this.status = 'disconnected';
      this.emitStatus();
      return;
    }

    try {
      const [allItems, allTransfers, allLines] = await Promise.all([
        db.items.toArray(),
        db.transfers.toArray(),
        db.transfer_items.toArray(),
      ]);
      const stockMap = computeStockMap(allItems, allTransfers, allLines);
      const transferMap = new Map(allTransfers.map((t) => [t.id, t]));

      // 1) Upsert / delete items
      for (const item of payload.items) {
        if (item.is_deleted) {
          await supabase.from('items').delete().eq('id', item.id);
          continue;
        }

        let imageUrl: string | null = null;
        if (item.images?.[0]) {
          try {
            const uploaded = await ensureRemoteImageUrl(item.id, item.images[0]);
            imageUrl = uploaded.url;
            if (uploaded.uploaded && imageUrl) {
              // Guardar URL pública en Dexie para no volver a subir
              const nextImages = [imageUrl, ...item.images.slice(1)];
              await db.items.update(item.id, { images: nextImages });
            }
          } catch (imgErr) {
            console.warn('[SupabaseSync] Imagen no subida:', imgErr);
          }
        }

        const currentQty = stockMap.get(item.id)?.stock ?? 0;
        const { error } = await supabase.from('items').upsert(
          {
            id: item.id,
            code: item.codigo.trim() || null,
            name: item.nombre,
            type: item.tipo || null,
            quantity: currentQty,
            min_stock: getEffectiveMinStock(item.min_stock),
            image_url: imageUrl,
            updated_at: toIso(item.updated_at),
          },
          { onConflict: 'id' }
        );
        if (error) throw error;
      }

      // 2) Upsert / delete movements (transfer_items)
      for (const line of payload.transfer_items) {
        if (line.is_deleted) {
          await supabase.from('movements').delete().eq('id', line.id);
          continue;
        }
        const transfer = transferMap.get(line.transfer_id);
        if (!transfer || transfer.is_deleted) {
          await supabase.from('movements').delete().eq('id', line.id);
          continue;
        }

        const { error } = await supabase.from('movements').upsert(
          {
            id: line.id,
            item_id: line.item_id,
            movement_type: transfer.type,
            quantity: line.quantity,
            person: transfer.person,
            note: encodeMovementNote(transfer.area, transfer.detail),
            created_at: toIso(transfer.timestamp || line.created_at),
          },
          { onConflict: 'id' }
        );
        if (error) throw error;
      }

      this.status = 'connected';
      this.lastError = null;
      this.emitStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.status = 'error';
      this.lastError = msg;
      this.emitStatus();
      console.warn('[SupabaseSync] Error enviando cambios:', msg);
    }
  }
}

/**
 * Migración segura de TODOS los datos locales (Dexie / IndexedDB) a Supabase.
 * - Comprime y sube imágenes Base64 a WebP en `product-images`.
 * - Usa `.upsert(..., { onConflict: 'id' })` en `items` y luego `movements`.
 * - NUNCA borra los datos locales automáticamente.
 */
export async function migrateLocalDataToSupabase(): Promise<MigrationResult> {
  const result: MigrationResult = {
    itemsUploaded: 0,
    movementsUploaded: 0,
    imagesUploaded: 0,
    errors: [],
  };

  const [allItems, allTransfers, allLines] = await Promise.all([
    db.items.toArray(),
    db.transfers.toArray(),
    db.transfer_items.toArray(),
  ]);

  const activeItems = allItems.filter((i) => !i.is_deleted);
  const activeItemIds = new Set(activeItems.map((i) => i.id));
  const transferMap = new Map(
    allTransfers.filter((t) => !t.is_deleted).map((t) => [t.id, t])
  );
  const stockMap = computeStockMap(allItems, allTransfers, allLines);

  // 1. Subir imágenes Base64 (si las hay) y preparar filas de `items`
  const itemRows: SupabaseItemRow[] = [];
  for (const item of activeItems) {
    let imageUrl: string | null = null;
    if (item.images?.[0]) {
      try {
        const res = await ensureRemoteImageUrl(item.id, item.images[0]);
        imageUrl = res.url;
        if (res.uploaded && imageUrl) {
          result.imagesUploaded++;
          // Actualizar URL remota en caché local sin borrar el registro
          await db.items.update(item.id, {
            images: [imageUrl, ...item.images.slice(1)],
          });
        }
      } catch (err) {
        result.errors.push(
          `Imagen "${item.nombre}": ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    itemRows.push({
      id: item.id,
      code: item.codigo.trim() || null,
      name: item.nombre,
      type: item.tipo || null,
      quantity: stockMap.get(item.id)?.stock ?? 0,
      min_stock: getEffectiveMinStock(item.min_stock),
      image_url: imageUrl,
      updated_at: toIso(item.updated_at),
    });
  }

  // Upsert en lotes de items
  if (itemRows.length > 0) {
    const { error } = await supabase
      .from('items')
      .upsert(itemRows, { onConflict: 'id' });
    if (error) {
      result.errors.push(`Tabla items: ${error.message}`);
    } else {
      result.itemsUploaded = itemRows.length;
    }
  }

  // 2. Preparar y subir `movements`
  const movementRows: SupabaseMovementRow[] = [];
  for (const line of allLines) {
    if (line.is_deleted) continue;
    if (!activeItemIds.has(line.item_id)) continue;
    const transfer = transferMap.get(line.transfer_id);
    if (!transfer) continue;

    movementRows.push({
      id: line.id,
      item_id: line.item_id,
      movement_type: transfer.type,
      quantity: line.quantity,
      person: transfer.person,
      note: encodeMovementNote(transfer.area, transfer.detail),
      created_at: toIso(transfer.timestamp || line.created_at),
    });
  }

  if (movementRows.length > 0) {
    const { error } = await supabase
      .from('movements')
      .upsert(movementRows, { onConflict: 'id' });
    if (error) {
      result.errors.push(`Tabla movements: ${error.message}`);
    } else {
      result.movementsUploaded = movementRows.length;
    }
  }

  return result;
}
