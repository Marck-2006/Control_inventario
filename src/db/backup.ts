import JSZip from 'jszip';
import { db } from './db';
import { getOrCreateDeviceId, syncService } from '../services/SyncService';
import type { Item, SyncDeltaPayload, SyncMergeResult, Transfer, TransferItem } from '../types';
import { formatFileDateStamp } from '../utils/formatters';

interface BackupItemRecord extends Omit<Item, 'images'> {
  /** Referencias relativas dentro del ZIP (ej. "images/<id>_0.webp") o data URLs */
  images: string[];
}

interface BackupDatabaseJson {
  schemaVersion: number;
  exportedAt: number;
  deviceId: string;
  items: BackupItemRecord[];
  transfers: Transfer[];
  transfer_items: TransferItem[];
}

function parseDataUrl(dataUrl: string): { mime: string; ext: string; base64: string } | null {
  const match = /^data:(image\/([a-zA-Z0-9+.-]+));base64,(.+)$/.exec(dataUrl);
  if (!match) return null;
  const mime = match[1];
  const rawExt = match[2].toLowerCase();
  const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
  return { mime, ext, base64: match[3] };
}

function extToMime(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'image/jpeg';
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Empaqueta toda la base de datos local (JSON) y las imágenes en un archivo .zip descargable.
 */
export async function exportBackupZip(): Promise<string> {
  const [items, transfers, transfer_items] = await Promise.all([
    db.items.toArray(),
    db.transfers.toArray(),
    db.transfer_items.toArray(),
  ]);

  const zip = new JSZip();
  const imagesFolder = zip.folder('images');

  const serializedItems: BackupItemRecord[] = items.map((item) => {
    const refs: string[] = [];

    (item.images ?? []).forEach((imgDataUrl, idx) => {
      const parsed = parseDataUrl(imgDataUrl);
      if (parsed && imagesFolder) {
        const fileName = `${item.id}_${idx}.${parsed.ext}`;
        imagesFolder.file(fileName, parsed.base64, { base64: true });
        refs.push(`images/${fileName}`);
      } else {
        refs.push(imgDataUrl);
      }
    });

    return {
      ...item,
      images: refs,
    };
  });

  const dump: BackupDatabaseJson = {
    schemaVersion: 1,
    exportedAt: Date.now(),
    deviceId: getOrCreateDeviceId(),
    items: serializedItems,
    transfers,
    transfer_items,
  };

  zip.file('database.json', JSON.stringify(dump, null, 2));

  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const filename = `BodegaApp_Backup_${formatFileDateStamp()}.zip`;
  triggerDownload(blob, filename);
  return filename;
}

/**
 * Importa y restaura un respaldo .zip en IndexedDB.
 * - mode 'merge' (por defecto): fusiona usando LWW por updated_at (seguro con P2P).
 * - mode 'replace': limpia tablas locales antes de cargar el respaldo.
 */
export async function importBackupZip(
  file: File,
  mode: 'merge' | 'replace' = 'merge'
): Promise<SyncMergeResult> {
  const zip = await JSZip.loadAsync(file);
  const dbFile = zip.file('database.json');
  if (!dbFile) {
    throw new Error('El archivo .zip no contiene database.json');
  }

  const rawJson = await dbFile.async('string');
  const dump = JSON.parse(rawJson) as BackupDatabaseJson;

  if (!Array.isArray(dump.items) || !Array.isArray(dump.transfers) || !Array.isArray(dump.transfer_items)) {
    throw new Error('Formato de database.json inválido');
  }

  const restoredItems: Item[] = await Promise.all(
    dump.items.map(async (rawItem) => {
      const restoredImages: string[] = [];
      for (const ref of rawItem.images ?? []) {
        if (ref.startsWith('data:')) {
          restoredImages.push(ref);
          continue;
        }
        const imgFile = zip.file(ref);
        if (imgFile) {
          const base64 = await imgFile.async('base64');
          const mime = extToMime(ref);
          restoredImages.push(`data:${mime};base64,${base64}`);
        }
      }
      return {
        ...rawItem,
        images: restoredImages,
      };
    })
  );

  if (mode === 'replace') {
    await db.transaction('rw', db.items, db.transfers, db.transfer_items, async () => {
      await db.items.clear();
      await db.transfers.clear();
      await db.transfer_items.clear();
      if (restoredItems.length) await db.items.bulkPut(restoredItems);
      if (dump.transfers.length) await db.transfers.bulkPut(dump.transfers);
      if (dump.transfer_items.length) await db.transfer_items.bulkPut(dump.transfer_items);
    });

    const totalApplied =
      restoredItems.length + dump.transfers.length + dump.transfer_items.length;

    syncService.notifyLocalChange();

    return {
      items: { inserted: restoredItems.length, updated: 0, skipped: 0 },
      transfers: { inserted: dump.transfers.length, updated: 0, skipped: 0 },
      transfer_items: { inserted: dump.transfer_items.length, updated: 0, skipped: 0 },
      totalApplied,
    };
  }

  const payload: SyncDeltaPayload = {
    schemaVersion: dump.schemaVersion ?? 1,
    exportedAt: dump.exportedAt ?? Date.now(),
    sinceTimestamp: 0,
    deviceId: dump.deviceId ?? 'backup-import',
    items: restoredItems,
    transfers: dump.transfers,
    transfer_items: dump.transfer_items,
  };

  return syncService.mergeDelta(payload);
}
