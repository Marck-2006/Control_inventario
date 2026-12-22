import Peer, { type DataConnection } from 'peerjs';
import type { SyncDeltaPayload } from '../types';
import { getOrCreateDeviceId, type SyncTransport } from './SyncService';

export interface PeerStatusSnapshot {
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  role: 'hub' | 'peer' | null;
  peerCount: number;
  lastError: string | null;
}

type StatusHandler = (snapshot: PeerStatusSnapshot) => void;
type DeltaHandler = (payload: SyncDeltaPayload) => Promise<void>;
type PeerReadyHandler = (sendFullState: (payload: SyncDeltaPayload) => Promise<void>) => Promise<void>;

interface WireMessage {
  kind: 'delta' | 'full-sync-request';
  senderDeviceId: string;
  payload?: SyncDeltaPayload;
}

const DEFAULT_ROOM_KEY = 'bodegaapp-ctrl-inv-2104';
const HUB_PEER_ID = `${DEFAULT_ROOM_KEY}-hub`;

function buildIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ];

  // Configuración opcional de TURN (ej. Metered OpenRelay) vía variables de entorno Vite
  const turnUrl = import.meta.env.VITE_TURN_URL?.trim();
  const turnUsername = import.meta.env.VITE_TURN_USERNAME?.trim();
  const turnCredential = import.meta.env.VITE_TURN_CREDENTIAL?.trim();

  if (turnUrl) {
    servers.push({
      urls: turnUrl,
      ...(turnUsername ? { username: turnUsername } : {}),
      ...(turnCredential ? { credential: turnCredential } : {}),
    });
  }

  return servers;
}

const ICE_SERVERS: RTCIceServer[] = buildIceServers();

const RECONNECT_DELAY_MS = 4000;

/**
 * Transporte P2P basado en WebRTC / PeerJS con elección automática de Hub.
 * - No requiere base de datos en la nube ni backend propio.
 * - Usa STUN públicos de Google para atravesar NAT entre Wi-Fi y datos móviles.
 * - Cuando un dispositivo se conecta/reconecta, dispara sincronización completa.
 */
export class PeerJsTransport implements SyncTransport {
  readonly name = 'PeerJS-WebRTC';

  private peer: Peer | null = null;
  private role: 'hub' | 'peer' | null = null;
  private connections = new Map<string, DataConnection>();
  private deltaHandlers = new Set<DeltaHandler>();
  private statusHandlers = new Set<StatusHandler>();
  private peerReadyHandlers = new Set<PeerReadyHandler>();
  private reconnectTimer: number | null = null;
  private destroyed = false;
  private lastError: string | null = null;
  private deviceId: string;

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

  getSnapshot(): PeerStatusSnapshot {
    const peerCount = this.getOpenConnections().length;
    if (this.destroyed || !this.peer) {
      return {
        status: 'disconnected',
        role: this.role,
        peerCount: 0,
        lastError: this.lastError,
      };
    }
    if (this.peer.open) {
      return {
        status: 'connected',
        role: this.role,
        peerCount,
        lastError: this.lastError,
      };
    }
    return {
      status: this.lastError ? 'error' : 'connecting',
      role: this.role,
      peerCount,
      lastError: this.lastError,
    };
  }

  private emitStatus(): void {
    const snap = this.getSnapshot();
    this.statusHandlers.forEach((h) => h(snap));
  }

  private getOpenConnections(): DataConnection[] {
    return Array.from(this.connections.values()).filter((c) => c.open);
  }

  async connect(): Promise<void> {
    this.destroyed = false;
    this.lastError = null;
    this.clearReconnectTimer();
    this.destroyPeerOnly();
    this.emitStatus();

    console.info('[BodegaSync] Iniciando conexión P2P (intentando rol HUB)...');
    this.startAsHub();
  }

  async disconnect(): Promise<void> {
    this.destroyed = true;
    this.clearReconnectTimer();
    this.destroyPeerOnly();
    this.role = null;
    this.emitStatus();
    console.info('[BodegaSync] Desconectado manualmente del canal P2P.');
  }

  async sendDelta(payload: SyncDeltaPayload): Promise<void> {
    const openConns = this.getOpenConnections();
    if (openConns.length === 0) {
      console.info(
        `[BodegaSync] Sin peers conectados en este momento (${payload.items.length} ítems, ${payload.transfers.length} mov., ${payload.transfer_items.length} líneas en cola local).`
      );
      return;
    }

    const msg: WireMessage = {
      kind: 'delta',
      senderDeviceId: this.deviceId,
      payload,
    };

    for (const conn of openConns) {
      try {
        conn.send(msg);
      } catch (err) {
        console.warn('[BodegaSync] Error enviando delta a peer', conn.peer, err);
      }
    }

    console.info(
      `[BodegaSync] Delta enviado a ${openConns.length} peer(s): ${payload.items.length} ítems, ${payload.transfers.length} mov., ${payload.transfer_items.length} líneas.`
    );
  }

  private startAsHub(): void {
    if (this.destroyed) return;
    this.role = 'hub';

    const peer = new Peer(HUB_PEER_ID, {
      secure: true,
      config: { iceServers: ICE_SERVERS },
    });
    this.peer = peer;

    peer.on('open', (id) => {
      console.info(`[BodegaSync] Conectado como HUB: ${id}`);
      this.lastError = null;
      this.emitStatus();
    });

    peer.on('connection', (conn) => {
      console.info(`[BodegaSync] Peer entrante conectado al HUB: ${conn.peer}`);
      this.setupConnection(conn);
    });

    peer.on('disconnected', () => {
      console.warn('[BodegaSync] HUB desconectado del servidor de señalización. Reconectando...');
      this.emitStatus();
      if (!this.destroyed && peer && !peer.destroyed) {
        try {
          peer.reconnect();
        } catch {
          this.scheduleReconnect();
        }
      }
    });

    peer.on('error', (err) => {
      if (err.type === 'unavailable-id') {
        console.info('[BodegaSync] HUB ya existe en la red; uniéndose como PEER...');
        this.destroyPeerOnly();
        this.startAsPeer();
        return;
      }
      console.warn('[BodegaSync] Error en HUB:', err.type, err.message);
      this.lastError = `${err.type}: ${err.message}`;
      this.emitStatus();
      if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error') {
        this.scheduleReconnect();
      }
    });
  }

  private startAsPeer(): void {
    if (this.destroyed) return;
    this.role = 'peer';

    const shortId = this.deviceId.replace(/-/g, '').slice(0, 10);
    const peerId = `${DEFAULT_ROOM_KEY}-${shortId}-${Math.floor(Math.random() * 1000)}`;

    const peer = new Peer(peerId, {
      secure: true,
      config: { iceServers: ICE_SERVERS },
    });
    this.peer = peer;

    peer.on('open', (id) => {
      console.info(`[BodegaSync] Conectado como PEER: ${id}. Enlazando con HUB...`);
      this.lastError = null;
      this.emitStatus();
      this.connectToHub(peer);
    });

    peer.on('disconnected', () => {
      console.warn('[BodegaSync] PEER desconectado de señalización. Reintentando...');
      this.emitStatus();
      this.scheduleReconnect();
    });

    peer.on('error', (err) => {
      console.warn('[BodegaSync] Error en PEER:', err.type, err.message);
      this.lastError = `${err.type}: ${err.message}`;
      this.emitStatus();
      if (err.type === 'peer-unavailable') {
        // El hub se desconectó: reintentar como hub
        this.scheduleReconnect();
      } else if (
        err.type === 'network' ||
        err.type === 'server-error' ||
        err.type === 'socket-error'
      ) {
        this.scheduleReconnect();
      }
    });
  }

  private connectToHub(peer: Peer): void {
    if (this.destroyed || !peer.open) return;
    const conn = peer.connect(HUB_PEER_ID, {
      reliable: true,
      serialization: 'json',
    });
    this.setupConnection(conn);
  }

  private setupConnection(conn: DataConnection): void {
    this.connections.set(conn.peer, conn);

    conn.on('open', () => {
      console.info(`[BodegaSync] Canal WebRTC abierto con ${conn.peer}`);
      this.lastError = null;
      this.emitStatus();

      // Enviar estado completo y pedir también el estado del otro dispositivo
      const sendToThisPeer = async (payload: SyncDeltaPayload) => {
        if (!conn.open) return;
        const msg: WireMessage = {
          kind: 'delta',
          senderDeviceId: this.deviceId,
          payload,
        };
        conn.send(msg);
      };

      this.peerReadyHandlers.forEach((h) => {
        void h(sendToThisPeer);
      });

      try {
        const req: WireMessage = {
          kind: 'full-sync-request',
          senderDeviceId: this.deviceId,
        };
        conn.send(req);
      } catch (err) {
        console.warn('[BodegaSync] Error solicitando sync inicial:', err);
      }
    });

    conn.on('data', (raw) => {
      const msg = raw as WireMessage;
      if (!msg || typeof msg !== 'object') return;
      if (msg.senderDeviceId === this.deviceId) return;

      if (msg.kind === 'full-sync-request') {
        const sendToThisPeer = async (payload: SyncDeltaPayload) => {
          if (!conn.open) return;
          const reply: WireMessage = {
            kind: 'delta',
            senderDeviceId: this.deviceId,
            payload,
          };
          conn.send(reply);
        };
        this.peerReadyHandlers.forEach((h) => {
          void h(sendToThisPeer);
        });
        return;
      }

      if (msg.kind === 'delta' && msg.payload) {
        console.info(
          `[BodegaSync] Delta recibido de ${conn.peer}: ${msg.payload.items?.length ?? 0} ítems, ${msg.payload.transfers?.length ?? 0} mov., ${msg.payload.transfer_items?.length ?? 0} líneas.`
        );
        this.deltaHandlers.forEach((h) => {
          void h(msg.payload as SyncDeltaPayload);
        });

        // Si soy HUB, retransmitir a los demás peers conectados
        if (this.role === 'hub') {
          for (const other of this.getOpenConnections()) {
            if (other.peer !== conn.peer) {
              try {
                other.send(msg);
              } catch (err) {
                console.warn('[BodegaSync] Error retransmitiendo delta:', err);
              }
            }
          }
        }
      }
    });

    conn.on('close', () => {
      console.info(`[BodegaSync] Conexión cerrada con ${conn.peer}`);
      this.connections.delete(conn.peer);
      this.emitStatus();
      if (this.role === 'peer' && !this.destroyed) {
        this.scheduleReconnect();
      }
    });

    conn.on('error', (err) => {
      console.warn(`[BodegaSync] Error en conexión con ${conn.peer}:`, err);
      this.connections.delete(conn.peer);
      this.emitStatus();
    });
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.destroyed) {
        void this.connect();
      }
    }, RECONNECT_DELAY_MS);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private destroyPeerOnly(): void {
    for (const conn of this.connections.values()) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
    this.connections.clear();

    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
  }
}
