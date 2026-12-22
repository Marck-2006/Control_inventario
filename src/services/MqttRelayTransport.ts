import mqtt, { type MqttClient } from 'mqtt';
import type { BaseEntity, Item, SyncDeltaPayload, Transfer, TransferItem } from '../types';
import { getOrCreateDeviceId, type SyncTransport } from './SyncService';

export interface RelayStatusSnapshot {
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  role: 'hub' | 'peer' | null;
  peerCount: number;
  lastError: string | null;
}

type StatusHandler = (snapshot: RelayStatusSnapshot) => void;
type DeltaHandler = (payload: SyncDeltaPayload) => Promise<void>;
type PeerReadyHandler = (sendFullState: (payload: SyncDeltaPayload) => Promise<void>) => Promise<void>;

const SHARED_ROOM_SECRET = '2104';
const DEFAULT_BROKER_URL =
  import.meta.env.VITE_MQTT_BROKER_URL?.trim() || 'wss://broker.emqx.io:8084/mqtt';
const PENDING_QUEUE_KEY = 'bodega_pending_sync_ts';

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const rawHash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`bodegaapp-aes-${secret}`)
  );
  return crypto.subtle.importKey('raw', rawHash, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function encryptJson(key: CryptoKey, data: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(data));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  return JSON.stringify({
    v: 1,
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipher)),
  });
}

async function decryptJson<T>(key: CryptoKey, raw: string): Promise<T | null> {
  try {
    const parsed = JSON.parse(raw) as { v?: number; iv?: string; ct?: string };
    if (!parsed || !parsed.iv || !parsed.ct) return null;
    const iv = base64ToBytes(parsed.iv);
    const ct = base64ToBytes(parsed.ct);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
      key,
      ct.buffer as ArrayBuffer
    );
    return JSON.parse(new TextDecoder().decode(plain)) as T;
  } catch {
    return null;
  }
}

export function markPendingSyncTimestamp(ts: number = Date.now()): void {
  const existing = Number(localStorage.getItem(PENDING_QUEUE_KEY) || '0');
  if (!Number.isFinite(existing) || existing <= 0 || ts < existing) {
    localStorage.setItem(PENDING_QUEUE_KEY, String(ts));
  }
}

export function clearPendingSyncTimestamp(): void {
  localStorage.removeItem(PENDING_QUEUE_KEY);
}

export function hasPendingSync(): boolean {
  return Boolean(localStorage.getItem(PENDING_QUEUE_KEY));
}

/**
 * Transporte de sincronización multi-red sobre MQTT WSS con cifrado E2E (AES-GCM).
 * - Funciona en Wi-Fi, datos móviles (4G/5G), NAT estricto y CGNAT.
 * - Usa mensajes `retained` por registro (`items/<id>`, `transfers/<id>`, `transfer_items/<id>`),
 *   por lo que funciona aunque celular y PC NO estén abiertos en el mismo segundo.
 * - Todo el contenido se cifra en el cliente con la clave compartida antes de enviarse.
 */
export class MqttRelayTransport implements SyncTransport {
  readonly name = 'MQTT-WSS-E2E';

  private client: MqttClient | null = null;
  private aesKey: CryptoKey | null = null;
  private topicPrefix = '';
  private deviceId: string;
  private status: RelayStatusSnapshot['status'] = 'disconnected';
  private lastError: string | null = null;
  private activePeers = new Map<string, number>();
  private deltaHandlers = new Set<DeltaHandler>();
  private statusHandlers = new Set<StatusHandler>();
  private peerReadyHandlers = new Set<PeerReadyHandler>();
  private destroyed = false;

  constructor() {
    this.deviceId = getOrCreateDeviceId();
  }

  onStatusChange(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    handler(this.getSnapshot());
    return () => this.statusHandlers.delete(handler);
  }

  onPeerReady(handler: PeerReadyHandler): () => void {
    this.peerReadyHandlers.add(handler);
    return () => this.peerReadyHandlers.delete(handler);
  }

  onDeltaReceived(handler: DeltaHandler): () => void {
    this.deltaHandlers.add(handler);
    return () => this.deltaHandlers.delete(handler);
  }

  getSnapshot(): RelayStatusSnapshot {
    const now = Date.now();
    for (const [id, lastSeen] of this.activePeers.entries()) {
      if (now - lastSeen > 120_000) this.activePeers.delete(id);
    }
    return {
      status: this.status,
      role: 'peer',
      peerCount: this.activePeers.size,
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

    const roomHash = (await sha256Hex(`bodegaapp-room-${SHARED_ROOM_SECRET}`)).slice(0, 20);
    this.topicPrefix = `bodegaapp/v1/${roomHash}`;
    this.aesKey = await deriveAesKey(SHARED_ROOM_SECRET);

    const clientId = `bodega_${this.deviceId.replace(/-/g, '').slice(0, 12)}_${Math.floor(
      Math.random() * 9000 + 1000
    )}`;

    console.info(`[BodegaSync] Conectando a relay WSS (${DEFAULT_BROKER_URL})...`);

    const client = mqtt.connect(DEFAULT_BROKER_URL, {
      clientId,
      clean: true,
      reconnectPeriod: 4000,
      connectTimeout: 12000,
      keepalive: 45,
    });
    this.client = client;

    client.on('connect', () => {
      if (this.destroyed) return;
      this.status = 'connected';
      this.lastError = null;
      console.info('[BodegaSync] Conectado al relay WSS cifrado E2E.');

      client.subscribe(`${this.topicPrefix}/#`, { qos: 1 }, (err) => {
        if (err) {
          this.lastError = `Subscribe error: ${err.message}`;
          console.warn('[BodegaSync] Error al suscribirse:', err);
          this.emitStatus();
          return;
        }
        console.info(`[BodegaSync] Suscrito a ${this.topicPrefix}/#`);
        this.publishPresence();

        // Si quedaron cambios pendientes locales mientras estaba offline, enviarlos ahora
        if (hasPendingSync()) {
          this.peerReadyHandlers.forEach((h) => {
            void h(async (payload) => {
              await this.sendDelta(payload);
              clearPendingSyncTimestamp();
            });
          });
        }
      });

      this.emitStatus();
    });

    client.on('reconnect', () => {
      if (this.destroyed) return;
      this.status = 'connecting';
      console.info('[BodegaSync] Reconectando al relay WSS...');
      this.emitStatus();
    });

    client.on('offline', () => {
      if (this.destroyed) return;
      this.status = 'disconnected';
      console.warn('[BodegaSync] Relay WSS offline.');
      this.emitStatus();
    });

    client.on('error', (err) => {
      if (this.destroyed) return;
      this.status = 'error';
      this.lastError = err.message || String(err);
      console.warn('[BodegaSync] Error en relay WSS:', err);
      this.emitStatus();
    });

    client.on('message', (topic, message) => {
      if (this.destroyed || !this.aesKey) return;
      void this.handleIncomingMessage(topic, message.toString('utf8'));
    });
  }

  async disconnect(): Promise<void> {
    this.destroyed = true;
    this.activePeers.clear();
    if (this.client) {
      try {
        this.client.end(true);
      } catch {
        // ignore
      }
      this.client = null;
    }
    this.status = 'disconnected';
    this.emitStatus();
  }

  private publishPresence(): void {
    if (!this.client || !this.client.connected || !this.aesKey) return;
    const topic = `${this.topicPrefix}/presence/${this.deviceId}`;
    this.client.publish(topic, JSON.stringify({ deviceId: this.deviceId, ts: Date.now() }), {
      qos: 0,
      retain: false,
    });
  }

  private async publishRecord<T extends BaseEntity>(
    table: 'items' | 'transfers' | 'transfer_items',
    record: T
  ): Promise<void> {
    if (!this.client || !this.client.connected || !this.aesKey) {
      throw new Error('Relay WSS no conectado');
    }
    const encrypted = await encryptJson(this.aesKey, record);
    const topic = `${this.topicPrefix}/${table}/${record.id}`;
    await new Promise<void>((resolve, reject) => {
      this.client!.publish(topic, encrypted, { qos: 1, retain: true }, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  async sendDelta(payload: SyncDeltaPayload): Promise<void> {
    if (!this.client || !this.client.connected || !this.aesKey) {
      markPendingSyncTimestamp(payload.exportedAt);
      console.info(
        '[BodegaSync] Sin conexión WSS; cambios marcados en cola pendiente para enviar al reconectar.'
      );
      return;
    }

    try {
      const tasks: Promise<void>[] = [];
      for (const item of payload.items) {
        tasks.push(this.publishRecord<Item>('items', item));
      }
      for (const tr of payload.transfers) {
        tasks.push(this.publishRecord<Transfer>('transfers', tr));
      }
      for (const line of payload.transfer_items) {
        tasks.push(this.publishRecord<TransferItem>('transfer_items', line));
      }
      await Promise.all(tasks);
      clearPendingSyncTimestamp();
      this.publishPresence();
      console.info(
        `[BodegaSync] Publicado en relay WSS (retained + E2E): ${payload.items.length} ítems, ${payload.transfers.length} mov., ${payload.transfer_items.length} líneas.`
      );
    } catch (err) {
      markPendingSyncTimestamp(payload.exportedAt);
      this.lastError = err instanceof Error ? err.message : String(err);
      this.status = 'error';
      this.emitStatus();
      console.warn('[BodegaSync] Error publicando delta en WSS:', err);
    }
  }

  private async handleIncomingMessage(topic: string, raw: string): Promise<void> {
    if (!topic.startsWith(`${this.topicPrefix}/`)) return;
    const sub = topic.slice(this.topicPrefix.length + 1);
    const parts = sub.split('/');
    const bucket = parts[0];

    if (bucket === 'presence') {
      try {
        const p = JSON.parse(raw) as { deviceId?: string; ts?: number };
        if (p.deviceId && p.deviceId !== this.deviceId) {
          this.activePeers.set(p.deviceId, Date.now());
          this.emitStatus();
        }
      } catch {
        // ignore
      }
      return;
    }

    if (!this.aesKey) return;
    if (bucket !== 'items' && bucket !== 'transfers' && bucket !== 'transfer_items') return;

    const record = await decryptJson<Item | Transfer | TransferItem>(this.aesKey, raw);
    if (!record || !record.id) return;

    const delta: SyncDeltaPayload = {
      schemaVersion: 1,
      exportedAt: Date.now(),
      sinceTimestamp: 0,
      deviceId: 'relay',
      items: bucket === 'items' ? [record as Item] : [],
      transfers: bucket === 'transfers' ? [record as Transfer] : [],
      transfer_items: bucket === 'transfer_items' ? [record as TransferItem] : [],
    };

    this.deltaHandlers.forEach((h) => {
      void h(delta);
    });
  }
}
