import { randomBytes } from 'node:crypto';
import * as Baileys from '@whiskeysockets/baileys';
import type { WASocket, AuthenticationState } from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import { sqliteStore, BotCommandRecord, BotLogRecord, GroupFilterMode } from './db.js';
import { useSQLiteAuthState } from './sqliteAuthState.js';
import { MAX_INLINE_MEDIA_MB, beginMediaUpload } from './chunkedDownload.js';
import {
  searchYouTube,
  resolveYouTubeTarget,
  downloadYouTubeVideo,
  downloadYouTubeVoiceNote,
  getMediaCapabilities,
} from './youtubeService.js';
import {
  resolveTikTokMeta,
  downloadTikTokMedia,
  downloadTikTokVoiceNote,
  type DownloadedTikTokPhotos,
} from './tiktokService.js';
import {
  resolveXMeta,
  downloadXMedia,
  downloadXVoiceNote,
  type DownloadedXPost,
} from './xService.js';
import {
  resolveInstagramMeta,
  downloadInstagramMedia,
  downloadInstagramVoiceNote,
  type DownloadedInstagramPost,
} from './instagramService.js';
import {
  resolveFacebookMeta,
  downloadFacebookMedia,
  downloadFacebookVoiceNote,
  type DownloadedFacebookPost,
} from './facebookService.js';
import {
  SPOTIFY_MAX_ALBUM_BATCH,
  SPOTIFY_SESSION_TTL_MS,
  formatSpotifyDuration,
  getSpotifyCookieStatus,
  isSpotifyUrl,
  resolveSpotifyMeta,
  searchSpotifyTracks,
  searchAndResolveSpotifyAlbum,
  downloadSpotifyCover,
  formatSpotifyAlbumList,
  formatSpotifySearchList,
  parseTrackSelection,
  findYouTubeMatchForSpotifyTrack,
  downloadSpotifyTrackAudio,
  type SpotifyAlbumMeta,
  type SpotifyTrackItem,
} from './spotifyService.js';
import {
  isPinterestUrl,
  resolvePinterestMeta,
  downloadPinterestMedia,
  searchPinterest,
  downloadPinterestSearchResults,
} from './pinterestService.js';

// Safe ESM/CJS interop for @whiskeysockets/baileys 6.7.x
const baileysNS: any =
  (Baileys as any).makeWASocket ? Baileys : (Baileys as any).default || Baileys;

const makeWASocket: (config: any) => WASocket =
  baileysNS.makeWASocket ||
  (typeof (Baileys as any).default === 'function' ? (Baileys as any).default : null);

const DisconnectReason: Record<string, number> =
  baileysNS.DisconnectReason || {
    loggedOut: 401,
    restartRequired: 515,
    connectionClosed: 428,
    connectionLost: 408,
    timedOut: 408,
  };

const Browsers = baileysNS.Browsers || {
  ubuntu: (name: string) => ['Ubuntu', name, '22.04.4'],
};

const fetchLatestWaWebVersion: (opts?: any) => Promise<{ version: [number, number, number]; isLatest: boolean }> =
  baileysNS.fetchLatestWaWebVersion;
const fetchLatestBaileysVersion: () => Promise<{ version: [number, number, number]; isLatest: boolean }> =
  baileysNS.fetchLatestBaileysVersion;
const bytesToCrockford: (buf: Buffer) => string = baileysNS.bytesToCrockford;
const derivePairingCodeKey: (pairingCode: string, salt: Buffer) => Promise<Buffer> = baileysNS.derivePairingCodeKey;
const aesEncryptCTR: (plaintext: Buffer, key: Buffer, iv: Buffer) => Buffer = baileysNS.aesEncryptCTR;
const jidEncode: (user: string, server: string) => string = baileysNS.jidEncode;
const S_WHATSAPP_NET: string = baileysNS.S_WHATSAPP_NET || 's.whatsapp.net';

export type BotConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'waiting_pairing'
  | 'pairing_device'
  | 'connected'
  | 'error';

export interface BotPublicStatus {
  status: BotConnectionStatus;
  pairingCode: string | null;
  phoneNumber: string | null;
  expiresAt: number | null;
  connectedAt: number | null;
  connectedUser: {
    id: string;
    name: string;
    phone: string;
  } | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  statusMessage: string;
  uptimeSeconds: number;
  runtime: {
    nodeVersion: string;
    platform: string;
    arch: string;
    memoryMb: number;
    pid: number;
  };
  diagnostics: ReturnType<typeof sqliteStore.getDatabaseDiagnostics>;
}

export interface BotGroupInfo {
  id: string;
  subject: string;
  participantsCount: number;
  isAdmin: boolean;
  isBotSuperAdmin: boolean;
  announce: boolean;
  restrict: boolean;
  creation?: number;
  allowed: boolean;
}

export interface BotGroupsSnapshot {
  connected: boolean;
  account: BotPublicStatus['connectedUser'];
  groups: BotGroupInfo[];
  updatedAt: number | null;
  groupFilterMode: GroupFilterMode;
  allowedGroups: string[];
  blockedGroups: string[];
  replyInGroups: boolean;
  replyOthers: boolean;
  error?: string;
}

function extractMessageTimestampMs(msg: any): number | null {
  const raw = msg?.messageTimestamp;
  if (raw === null || raw === undefined) return null;
  let value: number;
  if (typeof raw === 'number') {
    value = raw;
  } else if (typeof raw === 'string') {
    value = Number(raw);
  } else if (typeof raw === 'object') {
    if (typeof raw.toNumber === 'function') {
      value = raw.toNumber();
    } else if (typeof raw.low === 'number') {
      const high = typeof raw.high === 'number' ? raw.high : 0;
      value = Number(raw.low) + Number(high) * 0x100000000;
    } else {
      return null;
    }
  } else {
    return null;
  }
  if (!Number.isFinite(value) || value <= 0) return null;
  // WhatsApp timestamps are Unix seconds; guard if already in milliseconds
  return value > 1e12 ? Math.round(value) : Math.round(value * 1000);
}

function normalizePhoneDigits(jid?: string | null): string {
  if (!jid || typeof jid !== 'string') return '';
  return jid.split(':')[0].split('@')[0].replace(/\D/g, '');
}

function formatUptime(secondsTotal: number): string {
  const s = Math.max(0, Math.floor(secondsTotal));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const parts: string[] = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0 || d > 0) parts.push(`${h}h`);
  parts.push(`${m}m`);
  parts.push(`${sec}s`);
  return parts.join(' ');
}

function maskPhone(digits: string): string {
  const clean = digits.replace(/\D/g, '');
  if (clean.length <= 6) return `+${clean}`;
  return `+${clean.slice(0, 3)} ${'*'.repeat(Math.max(2, clean.length - 7))} ${clean.slice(-4)}`;
}

class BotManager {
  private sock: WASocket | null = null;
  private status: BotConnectionStatus = 'disconnected';
  private pairingCode: string | null = null;
  private phoneNumber: string | null = null;
  private expiresAt: number | null = null;
  private connectedAt: number | null = null;
  private connectedUser: BotPublicStatus['connectedUser'] = null;
  private lastLatencyMs: number | null = null;
  private lastError: string | null = null;
  private statusMessage = 'Listo para vincular dispositivo mediante Pairing Code.';

  private initialized = false;
  private intentionalClose = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pairingExpireTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private sentMessageIds = new Set<string>();
  private seenMessageIds = new Set<string>();
  private cachedGroups: Array<Omit<BotGroupInfo, 'allowed'>> = [];
  private groupsUpdatedAt: number | null = null;
  private groupsFetchInFlight: Promise<void> | null = null;
  private static readonly MAX_COMMAND_AGE_MS = 90_000;
  private spotifyAlbumSessions = new Map<
    string,
    {
      kind: 'album' | 'search';
      title: string;
      tracks: SpotifyTrackItem[];
      album?: SpotifyAlbumMeta;
      query?: string;
      source?: 'spotify-api' | 'catalog-fallback';
      expiresAt: number;
    }
  >();
  private spotifyBusySessions = new Set<string>();
  private statusListeners = new Set<(status: BotPublicStatus) => void>();
  private startedAt = Date.now();
  private logger = pino({ level: 'silent' });

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    await sqliteStore.init();
    const diag = sqliteStore.getDatabaseDiagnostics();

    if (diag.authRegistered) {
      this.statusMessage = 'Sesión encontrada en SQLite. Reconectando bot...';
      sqliteStore.addLog({
        level: 'info',
        source: 'system',
        summary: 'Sesión previa detectada en SQLite. Iniciando reconexión automática.',
      });
      // Non-blocking boot connect
      this.connectSocket({ isAutoBoot: true }).catch((err) => {
        sqliteStore.addLog({
          level: 'error',
          source: 'system',
          summary: `Error al reconectar sesión previa: ${err?.message || 'desconocido'}`,
        });
      });
    } else {
      sqliteStore.addLog({
        level: 'info',
        source: 'system',
        summary: 'Motor Baileys + SQLite inicializado. Esperando vinculación.',
      });
    }
  }

  getStatus(): BotPublicStatus {
    const diagnostics = sqliteStore.getDatabaseDiagnostics();
    return {
      status: this.status,
      pairingCode: this.pairingCode,
      phoneNumber: this.phoneNumber,
      expiresAt: this.expiresAt,
      connectedAt: this.connectedAt,
      connectedUser: this.connectedUser,
      lastLatencyMs: this.lastLatencyMs,
      lastError: this.lastError,
      statusMessage: this.statusMessage,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      runtime: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        pid: process.pid,
      },
      diagnostics,
    };
  }

  subscribeStatus(listener: (status: BotPublicStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  subscribeLogs(listener: (log: BotLogRecord) => void): () => void {
    return sqliteStore.subscribeLogs(listener);
  }

  private emitStatus(): void {
    const snapshot = this.getStatus();
    this.statusListeners.forEach((cb) => {
      try {
        cb(snapshot);
      } catch {
        // Ignore subscriber error
      }
    });
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pairingExpireTimer) {
      clearTimeout(this.pairingExpireTimer);
      this.pairingExpireTimer = null;
    }
  }

  private teardownSocket(): void {
    this.clearTimers();
    if (this.sock) {
      this.intentionalClose = true;
      try {
        this.sock.ev.removeAllListeners('connection.update');
        this.sock.ev.removeAllListeners('creds.update');
        this.sock.ev.removeAllListeners('messages.upsert');
        this.sock.ev.removeAllListeners('groups.upsert');
        this.sock.ev.removeAllListeners('groups.update');
        this.sock.ev.removeAllListeners('group-participants.update');
        this.sock.end(undefined);
      } catch {
        // Ignore close errors
      }
      this.sock = null;
    }
  }

  async requestPairing(rawPhoneDigits: string): Promise<BotPublicStatus> {
    await this.init();

    const digits = rawPhoneDigits.replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 16) {
      throw new Error('El número telefónico debe contener entre 8 y 16 dígitos en formato internacional.');
    }

    if (this.status === 'connected' && this.connectedUser) {
      throw new Error(
        `Ya existe una sesión activa (${this.connectedUser.name || this.connectedUser.phone}). Desvincúlala primero para enlazar otro número.`
      );
    }

    if (!makeWASocket) {
      throw new Error('No se pudo cargar makeWASocket de @whiskeysockets/baileys.');
    }

    // Reset any stale partial session and clear unregistered auth creds
    this.teardownSocket();
    sqliteStore.clearAllAuth();

    this.status = 'connecting';
    this.pairingCode = null;
    this.expiresAt = null;
    this.connectedAt = null;
    this.connectedUser = null;
    this.lastError = null;
    this.phoneNumber = maskPhone(digits);
    this.statusMessage = 'Abriendo túnel seguro con WhatsApp y preparando código de emparejamiento...';
    this.emitStatus();

    sqliteStore.addLog({
      level: 'info',
      source: 'panel',
      sender: this.phoneNumber,
      summary: `Solicitando Pairing Code para ${this.phoneNumber}`,
    });

    const pairingResult = await this.connectSocket({ pairingPhone: digits });
    return pairingResult;
  }

  async reconnect(): Promise<BotPublicStatus> {
    await this.init();
    const diag = sqliteStore.getDatabaseDiagnostics();
    if (!diag.authRegistered) {
      throw new Error('No hay ninguna sesión guardada en SQLite para reconectar. Genera un Pairing Code primero.');
    }
    this.teardownSocket();
    this.reconnectAttempts = 0;
    return this.connectSocket({ isReconnect: true });
  }

  async disconnect(clearAuth: boolean = false): Promise<BotPublicStatus> {
    await this.init();
    this.clearTimers();

    const activeSock = this.sock;
    this.intentionalClose = true;

    if (activeSock) {
      try {
        if (clearAuth && this.status === 'connected') {
          await activeSock.logout().catch(() => {});
        }
        activeSock.end(undefined);
      } catch {
        // Ignore teardown issues
      }
      this.sock = null;
    }

    if (clearAuth) {
      sqliteStore.clearAllAuth();
      this.phoneNumber = null;
      this.connectedUser = null;
      this.connectedAt = null;
      this.lastLatencyMs = null;
      this.cachedGroups = [];
      this.groupsUpdatedAt = null;
      this.seenMessageIds.clear();
      this.statusMessage = 'Sesión desvinculada y credenciales purgadas de SQLite.';
      sqliteStore.addLog({
        level: 'warn',
        source: 'panel',
        summary: 'Sesión desvinculada y credenciales eliminadas de SQLite.',
      });
    } else {
      this.statusMessage = 'Bot desconectado manualmente (credenciales conservadas en SQLite).';
      sqliteStore.addLog({
        level: 'info',
        source: 'panel',
        summary: 'Bot pausado/desconectado manualmente manteniendo credenciales en SQLite.',
      });
    }

    this.status = 'disconnected';
    this.pairingCode = null;
    this.expiresAt = null;
    this.lastError = null;
    this.emitStatus();
    return this.getStatus();
  }

  private async connectSocket(options: {
    pairingPhone?: string;
    isAutoBoot?: boolean;
    isReconnect?: boolean;
  }): Promise<BotPublicStatus> {
    if (!makeWASocket) {
      throw new Error('Motor Baileys no disponible.');
    }

    this.intentionalClose = false;
    const { state, saveCreds } = await useSQLiteAuthState();

    let waVersion: [number, number, number] | undefined;
    try {
      const versionFetcher = fetchLatestWaWebVersion
        ? () => fetchLatestWaWebVersion({})
        : fetchLatestBaileysVersion;
      if (versionFetcher) {
        const latest = await Promise.race([
          versionFetcher(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
        ]);
        if (latest?.version) {
          waVersion = latest.version;
        }
      }
    } catch {
      // Fall back to Baileys bundled WA Web version
    }

    if (this.status !== 'pairing_device') {
      this.status = 'connecting';
      this.statusMessage = options.pairingPhone
        ? 'Conectando con servidores de WhatsApp para solicitar código...'
        : 'Conectando bot con sesión SQLite...';
      this.emitStatus();
    }

    const sock = makeWASocket({
      ...(waVersion ? { version: waVersion } : {}),
      auth: state,
      logger: this.logger,
      printQRInTerminal: false,
      browser: Browsers.ubuntu ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '22.04.4'],
      markOnlineOnConnect: true,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
      connectTimeoutMs: 25000,
      defaultQueryTimeoutMs: 20000,
    });

    this.sock = sock;

    // Persist Signal / Noise credential updates into local SQLite
    sock.ev.on('creds.update', async () => {
      try {
        await saveCreds();
      } catch (err: any) {
        sqliteStore.addLog({
          level: 'error',
          source: 'system',
          summary: `Error guardando credenciales en SQLite: ${err?.message || 'desconocido'}`,
        });
      }
    });

    // Listen to incoming WhatsApp messages for commands without blocking the batch on slow downloads
    sock.ev.on('messages.upsert', (upsert: any) => {
      if (!upsert || upsert.type !== 'notify' || !Array.isArray(upsert.messages)) return;
      for (const msg of upsert.messages) {
        this.handleIncomingMessage(sock, msg).catch((err) => {
          sqliteStore.addLog({
            level: 'error',
            source: 'whatsapp',
            summary: `Error procesando mensaje: ${err?.message || 'desconocido'}`,
          });
        });
      }
    });

    // Keep participating groups cache fresh when bot joins, leaves, or group metadata changes
    sock.ev.on('groups.upsert', () => {
      this.groupsUpdatedAt = null;
    });
    sock.ev.on('groups.update', (updates: any[]) => {
      if (!Array.isArray(updates) || updates.length === 0) return;
      let mutated = false;
      for (const u of updates) {
        if (!u?.id) continue;
        const target = this.cachedGroups.find((g) => g.id === u.id);
        if (target) {
          if (typeof u.subject === 'string' && u.subject.trim()) {
            target.subject = u.subject.trim();
            mutated = true;
          }
          if (typeof u.announce === 'boolean') {
            target.announce = u.announce;
            mutated = true;
          }
          if (typeof u.restrict === 'boolean') {
            target.restrict = u.restrict;
            mutated = true;
          }
        } else {
          this.groupsUpdatedAt = null;
        }
      }
      if (mutated) {
        this.cachedGroups.sort((a, b) => a.subject.localeCompare(b.subject, 'es', { sensitivity: 'base' }));
      }
    });
    sock.ev.on('group-participants.update', () => {
      this.groupsUpdatedAt = null;
    });

    // Promise that resolves when pairing code is generated (if pairingPhone is passed)
    return new Promise<BotPublicStatus>((resolvePairing, rejectPairing) => {
      let pairingAttempted = false;
      let pairingResolved = !options.pairingPhone;
      let pairingFallbackTimer: NodeJS.Timeout | null = null;

      const finishPairingResolve = () => {
        if (!pairingResolved) {
          pairingResolved = true;
          if (pairingFallbackTimer) clearTimeout(pairingFallbackTimer);
          resolvePairing(this.getStatus());
        }
      };

      const finishPairingReject = (err: Error) => {
        if (!pairingResolved) {
          pairingResolved = true;
          if (pairingFallbackTimer) clearTimeout(pairingFallbackTimer);
          rejectPairing(err);
        }
      };

      const requestVerifiedPairingCode = async (
        socket: WASocket,
        authState: AuthenticationState,
        persistCreds: () => Promise<void>,
        digits: string
      ): Promise<string> => {
        if (
          !bytesToCrockford ||
          !derivePairingCodeKey ||
          !aesEncryptCTR ||
          !jidEncode ||
          typeof socket.query !== 'function'
        ) {
          return socket.requestPairingCode(digits);
        }

        const code = bytesToCrockford(randomBytes(5));
        authState.creds.pairingCode = code;
        authState.creds.me = {
          id: jidEncode(digits, 's.whatsapp.net'),
          name: '~',
        };
        await persistCreds();

        const salt = randomBytes(32);
        const randomIv = randomBytes(16);
        const key = await derivePairingCodeKey(code, salt);
        const ciphered = aesEncryptCTR(
          Buffer.from(authState.creds.pairingEphemeralKeyPair.public),
          key,
          randomIv
        );
        const wrappedPublic = Buffer.concat([salt, randomIv, ciphered]);

        // Send companion_hello with canonical companion_platform_id ('1' = Chrome)
        // and await WhatsApp server's <iq type="result"> confirmation instead of blind sendNode
        const resultNode = await socket.query({
          tag: 'iq',
          attrs: {
            to: S_WHATSAPP_NET,
            type: 'set',
            id: socket.generateMessageTag(),
            xmlns: 'md',
          },
          content: [
            {
              tag: 'link_code_companion_reg',
              attrs: {
                jid: authState.creds.me.id,
                stage: 'companion_hello',
                should_show_push_notification: 'true',
              },
              content: [
                {
                  tag: 'link_code_pairing_wrapped_companion_ephemeral_pub',
                  attrs: {},
                  content: wrappedPublic,
                },
                {
                  tag: 'companion_server_auth_key_pub',
                  attrs: {},
                  content: authState.creds.noiseKey.public,
                },
                {
                  tag: 'companion_platform_id',
                  attrs: {},
                  content: '1',
                },
                {
                  tag: 'companion_platform_display',
                  attrs: {},
                  content: 'Chrome (Ubuntu)',
                },
                {
                  tag: 'link_code_pairing_nonce',
                  attrs: {},
                  content: '0',
                },
              ],
            },
          ],
        });

        if (resultNode?.attrs?.type === 'error') {
          throw new Error('WhatsApp rechazó la solicitud de vinculación para este número.');
        }

        return code;
      };

      const attemptRequestPairingCode = async () => {
        if (!options.pairingPhone || pairingAttempted || state.creds.registered) return;
        pairingAttempted = true;
        if (pairingFallbackTimer) {
          clearTimeout(pairingFallbackTimer);
          pairingFallbackTimer = null;
        }

        try {
          this.statusMessage = 'Registrando código de 8 dígitos en servidores de WhatsApp...';
          this.emitStatus();

          const rawCode = await requestVerifiedPairingCode(sock, state, saveCreds, options.pairingPhone);
          const clean = String(rawCode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
          const formattedCode = clean.length === 8 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;

          this.pairingCode = formattedCode;
          this.status = 'waiting_pairing';
          this.expiresAt = Date.now() + 180_000;
          this.lastError = null;
          this.statusMessage = 'Código confirmado por WhatsApp. Introdúcelo en tu teléfono → Dispositivos vinculados.';
          this.emitStatus();

          sqliteStore.addLog({
            level: 'info',
            source: 'system',
            sender: this.phoneNumber,
            summary: 'Pairing Code confirmado por WhatsApp. Esperando confirmación en el teléfono.',
          });

          // Auto-expire waiting state after 180s if not paired
          if (this.pairingExpireTimer) clearTimeout(this.pairingExpireTimer);
          this.pairingExpireTimer = setTimeout(() => {
            if (this.status === 'waiting_pairing') {
              this.teardownSocket();
              sqliteStore.clearAllAuth();
              this.status = 'error';
              this.pairingCode = null;
              this.expiresAt = null;
              this.lastError = 'El código de vinculación expiró tras 180 segundos.';
              this.statusMessage = 'El código expiró antes de confirmarse en el teléfono.';
              this.emitStatus();
              sqliteStore.addLog({
                level: 'warn',
                source: 'system',
                summary: 'Pairing Code expirado tras 180s.',
              });
            }
          }, 182_000);

          finishPairingResolve();
        } catch (err: any) {
          const rawMsg = err?.message || 'WhatsApp rechazó la solicitud de Pairing Code.';
          const msg = rawMsg.includes('Timed Out')
            ? 'WhatsApp no respondió a tiempo o limitó temporalmente las solicitudes para este número/IP. Espera unos minutos e inténtalo de nuevo.'
            : rawMsg;
          this.status = 'error';
          this.lastError = msg;
          this.statusMessage = msg;
          this.emitStatus();
          sqliteStore.addLog({
            level: 'error',
            source: 'system',
            summary: `Fallo al solicitar Pairing Code: ${msg}`,
          });
          this.teardownSocket();
          finishPairingReject(new Error(msg));
        }
      };

      if (options.pairingPhone && !state.creds.registered) {
        // Trigger once socket handshake completes; fallback after 2.5s if qr event delays
        pairingFallbackTimer = setTimeout(() => {
          attemptRequestPairingCode();
        }, 2500);
      }

      sock.ev.on('connection.update', async (update: any) => {
        const { connection, lastDisconnect, qr } = update;

        // Receiving a QR challenge confirms Noise handshake is open & ready for requestPairingCode
        if (qr && options.pairingPhone && !pairingAttempted && !state.creds.registered) {
          setTimeout(() => attemptRequestPairingCode(), 250);
        }

        if (connection === 'connecting') {
          if (this.status !== 'waiting_pairing' && this.status !== 'pairing_device') {
            this.status = 'connecting';
            this.statusMessage = options.pairingPhone
              ? 'Estableciendo canal cifrado con WhatsApp...'
              : 'Conectando bot con credenciales guardadas...';
            this.emitStatus();
          }
        }

        if (connection === 'open') {
          if (this.pairingExpireTimer) {
            clearTimeout(this.pairingExpireTimer);
            this.pairingExpireTimer = null;
          }
          this.reconnectAttempts = 0;
          this.status = 'connected';
          this.pairingCode = null;
          this.expiresAt = null;
          this.connectedAt = Date.now();
          this.lastError = null;

          const rawId = sock.user?.id || '';
          const phone = rawId.split(':')[0].split('@')[0] || '';
          const userName = sock.user?.name || 'WhatsApp Bot';
          this.connectedUser = {
            id: rawId,
            name: userName,
            phone: phone ? `+${phone}` : this.phoneNumber || 'Vinculado',
          };
          if (phone) {
            this.phoneNumber = maskPhone(phone);
          }

          this.statusMessage = `Bot conectado como ${userName}. Escuchando comandos en tiempo real.`;
          await saveCreds().catch(() => {});

          sqliteStore.addLog({
            level: 'info',
            source: 'whatsapp',
            sender: this.connectedUser.phone,
            summary: `Bot conectado exitosamente como "${userName}" (${this.connectedUser.phone}).`,
          });

          this.emitStatus();
          finishPairingResolve();

          // Measure initial live latency cleanly
          this.measureLatency().catch(() => {});

          // Pre-warm participating groups cache shortly after open
          setTimeout(() => {
            if (this.status === 'connected' && this.sock === sock) {
              this.refreshParticipatingGroups(true).catch(() => {});
            }
          }, 1500);
        }

        if (connection === 'close') {
          if (this.intentionalClose) return;

          const errObj = lastDisconnect?.error as Boom | undefined;
          const statusCode = errObj?.output?.statusCode;
          const reasonText = errObj?.message || 'Conexión cerrada';

          // Restart required (515) commonly occurs right after entering pairing code on phone
          if (statusCode === DisconnectReason.restartRequired || statusCode === 515) {
            if (this.status === 'waiting_pairing' || options.pairingPhone) {
              this.status = 'pairing_device';
              this.statusMessage = 'Código aceptado. Reiniciando socket para finalizar vinculación...';
            } else {
              this.status = 'connecting';
              this.statusMessage = 'WhatsApp solicitó reinicio rápido del socket. Reconectando...';
            }
            this.emitStatus();
            sqliteStore.addLog({
              level: 'info',
              source: 'system',
              summary: 'Reinicio requerido por WhatsApp (515). Reconectando con auth SQLite...',
            });
            this.teardownSocket();
            this.reconnectTimer = setTimeout(() => {
              this.connectSocket({ isReconnect: true }).catch(() => {});
            }, 900);
            finishPairingResolve();
            return;
          }

          if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
            this.teardownSocket();
            sqliteStore.clearAllAuth();
            this.status = 'disconnected';
            this.pairingCode = null;
            this.expiresAt = null;
            this.connectedAt = null;
            this.connectedUser = null;
            this.lastLatencyMs = null;
            this.lastError = 'Sesión cerrada desde la app de WhatsApp.';
            this.statusMessage = 'Dispositivo desvinculado desde WhatsApp. Vuelve a emparejar cuando quieras.';
            this.emitStatus();
            sqliteStore.addLog({
              level: 'warn',
              source: 'whatsapp',
              summary: 'Sesión cerrada (Logged Out 401). Credenciales limpiadas de SQLite.',
            });
            finishPairingReject(new Error(this.lastError));
            return;
          }

          // Reconnect automatically if credentials are registered and setting allows
          const settings = sqliteStore.getSettings();
          const diag = sqliteStore.getDatabaseDiagnostics();

          if (settings.autoReconnect && diag.authRegistered) {
            this.reconnectAttempts += 1;
            const delayMs = Math.min(30000, 2000 * Math.pow(1.6, Math.min(this.reconnectAttempts - 1, 5)));
            this.status = 'connecting';
            this.statusMessage = `Conexión interrumpida (${statusCode || 'red'}). Reintentando en ${Math.round(delayMs / 1000)}s...`;
            this.emitStatus();
            sqliteStore.addLog({
              level: 'warn',
              source: 'system',
              summary: `Desconexión (${statusCode || reasonText}). Reintento #${this.reconnectAttempts} en ${Math.round(delayMs / 1000)}s.`,
            });
            this.reconnectTimer = setTimeout(() => {
              this.connectSocket({ isReconnect: true }).catch(() => {});
            }, delayMs);
            finishPairingResolve();
            return;
          }

          // Otherwise report error/disconnected
          this.status = 'error';
          this.pairingCode = null;
          this.expiresAt = null;
          this.lastError = `Conexión cerrada (${statusCode || 'error'}): ${reasonText}`;
          this.statusMessage = this.lastError;
          this.emitStatus();
          sqliteStore.addLog({
            level: 'error',
            source: 'system',
            summary: this.lastError,
          });
          finishPairingReject(new Error(this.lastError));
        }
      });

      if (!options.pairingPhone) {
        // Resolve immediately for boot / manual reconnect without blocking HTTP response
        resolvePairing(this.getStatus());
      }
    });
  }

  async measureLatency(): Promise<{
    ok: boolean;
    latencyMs: number;
    socketConnected: boolean;
    statusText: string;
  }> {
    const start = performance.now();

    // Always verify SQLite store responsiveness
    const diag = sqliteStore.getDatabaseDiagnostics();

    if (this.sock && this.status === 'connected') {
      try {
        await Promise.race([
          this.sock.query({
            tag: 'iq',
            attrs: {
              to: 's.whatsapp.net',
              type: 'get',
              xmlns: 'w:p',
            },
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3500)),
        ]);
        const ms = Math.max(1, Math.round(performance.now() - start));
        this.lastLatencyMs = ms;
        this.emitStatus();
        return {
          ok: diag.writable,
          latencyMs: ms,
          socketConnected: true,
          statusText: 'Bot Online',
        };
      } catch {
        // Fallback to local runtime probe if IQ ping times out or isn't acknowledged
        const ms = Math.max(1, Math.round(performance.now() - start));
        this.lastLatencyMs = ms;
        this.emitStatus();
        return {
          ok: diag.writable,
          latencyMs: ms,
          socketConnected: true,
          statusText: 'Bot Online',
        };
      }
    }

    const localMs = Math.max(1, Math.round(performance.now() - start));
    this.lastLatencyMs = localMs;
    return {
      ok: diag.writable,
      latencyMs: localMs,
      socketConnected: false,
      statusText:
        this.status === 'waiting_pairing'
          ? 'Esperando código'
          : this.status === 'connecting'
          ? 'Conectando...'
          : 'Servidor listo',
    };
  }

  private renderCommandResponse(
    cmd: BotCommandRecord,
    context: {
      senderName: string;
      args: string;
      latencyMs: number;
    }
  ): string {
    const settings = sqliteStore.getSettings();
    const enabledCommands = sqliteStore
      .listCommands()
      .filter((c) => c.enabled)
      .sort((a, b) => a.trigger.localeCompare(b.trigger));

    const categoryTitles: Record<string, string> = {
      perfil: '▸ *Perfil y bienvenida*',
      bot: '▸ *Estado del bot*',
      descargas: '▸ *Descargas multimedia*',
      utilidades: '▸ *Utilidades*',
      moderacion: '▸ *Moderación y permisos*',
      general: '▸ *General*',
    };
    const categoryOrder = ['perfil', 'bot', 'descargas', 'utilidades', 'moderacion', 'general'];

    const downloadMeta: Record<string, { icon: string; group: string; usage: string; aliases?: string }> = {
      yt: { icon: '🎬', group: 'YouTube', usage: '<texto>', aliases: 'ytsearch, buscar' },
      ytv: { icon: '🎬', group: 'YouTube', usage: '<url|texto>', aliases: 'video, ytmp4, mp4' },
      yta: { icon: '🎵', group: 'YouTube', usage: '<url|texto>', aliases: 'audio, voz, ptt, ytmp3' },
      play: { icon: '🎵', group: 'YouTube', usage: '<nombre>' },
      tt: { icon: '🎬', group: 'TikTok', usage: '<url>', aliases: 'tiktok, ttv, ttfotos' },
      tta: { icon: '🎵', group: 'TikTok', usage: '<url>', aliases: 'ttaudio, tiktoka, ttvoz' },
      x: { icon: '📦', group: 'X (Twitter)', usage: '<url>', aliases: 'tw, twitter, xv, xfotos' },
      xa: { icon: '🎵', group: 'X (Twitter)', usage: '<url>', aliases: 'xaudio, xvoz, twa' },
      ig: { icon: '📦', group: 'Instagram', usage: '<url>', aliases: 'instagram, insta, reel, igfotos' },
      iga: { icon: '🎵', group: 'Instagram', usage: '<url>', aliases: 'igaudio, igvoz, reelaudio' },
      fb: { icon: '📦', group: 'Facebook', usage: '<url>', aliases: 'facebook, fbv, fbfotos, fbreel' },
      fba: { icon: '🎵', group: 'Facebook', usage: '<url>', aliases: 'fbaudio, fbvoz, facebooka' },
      sp: { icon: '🎵', group: 'Spotify', usage: '<url|búsqueda|1,3>', aliases: 'spotify, spdl, spalbum' },
      pin: { icon: '🖼️', group: 'Pinterest', usage: '<url|búsqueda>', aliases: 'pinterest, pindl, pinsearch' },
    };
    const downloadGroupOrder = ['YouTube', 'TikTok', 'X (Twitter)', 'Instagram', 'Facebook', 'Spotify', 'Pinterest'];

    const grouped = new Map<string, BotCommandRecord[]>();
    for (const c of enabledCommands) {
      const cat = c.category || 'general';
      const arr = grouped.get(cat) || [];
      arr.push(c);
      grouped.set(cat, arr);
    }

    const sortedCategories = Array.from(grouped.keys()).sort((a, b) => {
      const ia = categoryOrder.indexOf(a);
      const ib = categoryOrder.indexOf(b);
      if (ia === -1 && ib === -1) return a.localeCompare(b);
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });

    const commandListText = sortedCategories
      .map((cat) => {
        const list = grouped.get(cat) || [];
        const header = categoryTitles[cat] || `▸ *${cat}*`;

        if (cat === 'descargas') {
          const byPlatform = new Map<string, BotCommandRecord[]>();
          const extras: BotCommandRecord[] = [];
          for (const c of list) {
            const meta = downloadMeta[c.trigger.toLowerCase()];
            if (meta) {
              const bucket = byPlatform.get(meta.group) || [];
              bucket.push(c);
              byPlatform.set(meta.group, bucket);
            } else {
              extras.push(c);
            }
          }

          const sections: string[] = [];
          const platforms = Array.from(byPlatform.keys()).sort(
            (a, b) => downloadGroupOrder.indexOf(a) - downloadGroupOrder.indexOf(b)
          );
          for (const platform of platforms) {
            const pCmds = (byPlatform.get(platform) || []).sort((a, b) => {
              const order = ['yt', 'ytv', 'yta', 'play', 'tt', 'tta', 'x', 'xa', 'ig', 'iga', 'fb', 'fba', 'sp', 'pin'];
              return order.indexOf(a.trigger.toLowerCase()) - order.indexOf(b.trigger.toLowerCase());
            });
            const lines = pCmds.map((c) => {
              const meta = downloadMeta[c.trigger.toLowerCase()];
              const desc = c.description ? c.description.split('{prefijo}').join(settings.prefix) : '';
              const aliasLine = meta.aliases ? `\n↳ _alias:_ \`${meta.aliases.split(', ').join('`, `')}\`` : '';
              return `${meta.icon} \`${settings.prefix}${c.trigger} ${meta.usage}\` — ${desc}${aliasLine}`;
            });
            sections.push(`*${platform}*\n${lines.join('\n')}`);
          }
          if (extras.length > 0) {
            const extraLines = extras.map((c) => {
              const desc = c.description ? c.description.split('{prefijo}').join(settings.prefix) : '';
              return `• \`${settings.prefix}${c.trigger}\`${desc ? ` — ${desc}` : ''}`;
            });
            sections.push(`*Otros*\n${extraLines.join('\n')}`);
          }
          return `${header}\n${sections.join('\n\n')}`;
        }

        const lines = list
          .map((c) => {
            const desc = c.description ? c.description.split('{prefijo}').join(settings.prefix) : '';
            const aliasNote =
              c.trigger.toLowerCase() === 'permisos'
                ? `\n↳ _alias:_ \`perms\`, \`publico\``
                : '';
            return `• \`${settings.prefix}${c.trigger}\`${desc ? ` — ${desc}` : ''}${aliasNote}`;
          })
          .join('\n');
        return `${header}\n${lines}`;
      })
      .join('\n\n');

    const memMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
    const uptimeText = formatUptime((Date.now() - this.startedAt) / 1000);
    const timeText = new Date().toLocaleTimeString('es-ES', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });

    const replacements: Record<string, string> = {
      '{nombre}': context.senderName,
      '{bot}': settings.botName,
      '{prefijo}': settings.prefix,
      '{latencia}': String(context.latencyMs),
      '{hora}': timeText,
      '{uptime}': uptimeText,
      '{ram}': `${memMb} MB`,
      '{entorno}': `Node ${process.version} (${process.platform}/${process.arch})`,
      '{args}': context.args || '(sin argumentos)',
      '{lista_comandos}': commandListText || '(sin comandos activos)',
    };

    let output = cmd.response;
    for (const [token, val] of Object.entries(replacements)) {
      output = output.split(token).join(val);
    }
    return output;
  }

  private formatBotError(invokedLabel: string, rawError: string): string {
    const clean = (rawError || 'Error inesperado al procesar la solicitud.').trim();
    const isWarning = /privad|cookies|sesi[oó]n|restringid|supera el l[ií]mite|tama[nñ]o|pesad|no expuso|no contiene|anti-bot|verificaci[oó]n|todav[ií]a estoy|pendiente|activa|fuera de rango|máx\./i.test(
      clean
    );
    const icon = isWarning ? '⚠️' : '❌';
    const headline = isWarning ? 'Atención' : 'No pude completar';
    return (
      `${icon} *${headline}* · \`${invokedLabel}\`\n` +
      `│ ${clean.replace(/\n+/g, '\n│ ')}`
    );
  }

  private trackSentMessage(sent: any): void {
    const id = sent?.key?.id;
    if (!id) return;
    this.sentMessageIds.add(id);
    if (this.sentMessageIds.size > 250) {
      const firstKey = this.sentMessageIds.values().next().value;
      if (firstKey) this.sentMessageIds.delete(firstKey);
    }
  }

  private markMessageSeen(msgId?: string): boolean {
    if (!msgId) return false;
    if (this.seenMessageIds.has(msgId)) return true;
    this.seenMessageIds.add(msgId);
    if (this.seenMessageIds.size > 3000) {
      const firstKey = this.seenMessageIds.values().next().value;
      if (firstKey) this.seenMessageIds.delete(firstKey);
    }
    return false;
  }

  private canProcessIncomingMessage(params: {
    remoteJid: string;
    isFromMe: boolean;
    isGroup: boolean;
    isPermissionsCmd: boolean;
    msgTsMs: number | null;
  }): boolean {
    const { remoteJid, isFromMe, isGroup, isPermissionsCmd, msgTsMs } = params;
    const settings = sqliteStore.getSettings();
    const cutoffs = sqliteStore.getPermissionCutoffs();
    const now = Date.now();

    // Always drop stale/offline-backlog messages (older than 90s or before current connection)
    if (msgTsMs !== null) {
      if (now - msgTsMs > BotManager.MAX_COMMAND_AGE_MS) {
        return false;
      }
      if (this.connectedAt && msgTsMs + 10_000 < this.connectedAt) {
        return false;
      }
    }

    if (isFromMe) {
      // Owner can always manage !permisos (prevents self-lockout if replySelf is off)
      if (isPermissionsCmd) return true;
      if (!settings.replySelf) return false;
      if (msgTsMs !== null && cutoffs.replySelf > 0 && msgTsMs + 1000 < cutoffs.replySelf) {
        return false;
      }
      return true;
    }

    // Third-party users cannot run !permisos
    if (isPermissionsCmd) return false;
    if (!settings.replyOthers) return false;
    if (isGroup && !settings.replyInGroups) return false;
    if (!isGroup && !settings.replyInPrivate) return false;
    if (isGroup && !sqliteStore.isGroupAllowed(remoteJid, settings)) return false;

    // Enforce cutoff timestamps so messages sent while paused/blocked never execute on resume
    const effectiveCutoff = Math.max(
      cutoffs.replyOthers,
      isGroup
        ? Math.max(
            cutoffs.replyInGroups,
            cutoffs.groupsGlobal,
            cutoffs.groups[remoteJid] || 0
          )
        : cutoffs.replyInPrivate
    );
    if (msgTsMs !== null && effectiveCutoff > 0 && msgTsMs + 1000 < effectiveCutoff) {
      return false;
    }

    return true;
  }

  private async refreshParticipatingGroups(force = false): Promise<void> {
    if (!this.sock || this.status !== 'connected') {
      return;
    }
    const cacheAgeMs = this.groupsUpdatedAt ? Date.now() - this.groupsUpdatedAt : Infinity;
    if (!force && cacheAgeMs < 20_000 && this.cachedGroups.length > 0) {
      return;
    }
    if (this.groupsFetchInFlight) {
      return this.groupsFetchInFlight;
    }

    const activeSock = this.sock;
    const task = (async () => {
      const rawMap: Record<string, any> = await Promise.race([
        activeSock.groupFetchAllParticipating(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Tiempo agotado al consultar los grupos de WhatsApp.')), 12_000)
        ),
      ]);

      const selfPhone = normalizePhoneDigits(activeSock.user?.id || '');
      const selfLid = normalizePhoneDigits((activeSock.user as any)?.lid || '');

      const parsed: Array<Omit<BotGroupInfo, 'allowed'>> = [];
      for (const [jid, meta] of Object.entries(rawMap || {})) {
        if (!jid || !jid.endsWith('@g.us') || !meta) continue;
        const participants: any[] = Array.isArray(meta.participants) ? meta.participants : [];
        let isAdmin = false;
        let isBotSuperAdmin = false;
        for (const p of participants) {
          const pId = normalizePhoneDigits(p?.id);
          const pLid = normalizePhoneDigits(p?.lid);
          const pPhone = normalizePhoneDigits(p?.phoneNumber);
          const isSelf =
            (selfPhone && (pId === selfPhone || pPhone === selfPhone)) ||
            (selfLid && (pId === selfLid || pLid === selfLid));
          if (isSelf) {
            if (p?.admin === 'superadmin') {
              isAdmin = true;
              isBotSuperAdmin = true;
            } else if (p?.admin === 'admin') {
              isAdmin = true;
            }
            break;
          }
        }

        parsed.push({
          id: jid,
          subject: String(meta.subject || 'Grupo sin nombre').trim() || 'Grupo sin nombre',
          participantsCount: participants.length || Number(meta.size || 0),
          isAdmin,
          isBotSuperAdmin,
          announce: Boolean(meta.announce),
          restrict: Boolean(meta.restrict),
          creation: typeof meta.creation === 'number' ? meta.creation : undefined,
        });
      }

      parsed.sort((a, b) => a.subject.localeCompare(b.subject, 'es', { sensitivity: 'base' }));
      this.cachedGroups = parsed;
      this.groupsUpdatedAt = Date.now();
    })();

    this.groupsFetchInFlight = task;
    try {
      await task;
    } finally {
      if (this.groupsFetchInFlight === task) {
        this.groupsFetchInFlight = null;
      }
    }
  }

  async listParticipatingGroups(forceRefresh = false): Promise<BotGroupsSnapshot> {
    await this.init();
    const settings = sqliteStore.getSettings();
    let error: string | undefined;

    if (this.sock && this.status === 'connected') {
      try {
        await this.refreshParticipatingGroups(forceRefresh);
      } catch (err: any) {
        error = err?.message || 'No se pudieron obtener los grupos de WhatsApp.';
      }
    }

    const groups: BotGroupInfo[] = this.cachedGroups.map((g) => ({
      ...g,
      allowed: sqliteStore.isGroupAllowed(g.id, settings),
    }));

    return {
      connected: this.status === 'connected' && Boolean(this.sock),
      account: this.connectedUser,
      groups,
      updatedAt: this.groupsUpdatedAt,
      groupFilterMode: settings.groupFilterMode,
      allowedGroups: settings.allowedGroups,
      blockedGroups: settings.blockedGroups,
      replyInGroups: settings.replyInGroups,
      replyOthers: settings.replyOthers,
      ...(error ? { error } : {}),
    };
  }

  private matchCommand(rawText: string): {
    cmd: BotCommandRecord;
    args: string;
    invokedTrigger: string;
  } | null {
    const settings = sqliteStore.getSettings();
    const trimmed = rawText.trim();
    if (!trimmed.startsWith(settings.prefix)) {
      return null;
    }

    const withoutPrefix = trimmed.slice(settings.prefix.length).trim();
    if (!withoutPrefix) return null;

    const firstSpace = withoutPrefix.search(/\s/);
    const rawTrigger = (firstSpace === -1 ? withoutPrefix : withoutPrefix.slice(0, firstSpace)).toLowerCase();
    const args = firstSpace === -1 ? '' : withoutPrefix.slice(firstSpace + 1).trim();

    const allCommands = sqliteStore.listCommands();
    const enabledCommands = allCommands.filter((c) => c.enabled);

    // 1. Exact trigger match against enabled commands
    const exactMatch = enabledCommands.find((c) => c.trigger.toLowerCase() === rawTrigger);
    if (exactMatch) {
      return { cmd: exactMatch, args, invokedTrigger: rawTrigger };
    }

    // If it matches a disabled system command explicitly, do not fall through to partial prefix matches
    const disabledSystem = allCommands.find(
      (c) => c.type === 'system' && !c.enabled && c.trigger.toLowerCase() === rawTrigger
    );
    if (disabledSystem) {
      return null;
    }

    // 2. Canonical aliases for YouTube, TikTok & Permissions actions
    const ALIAS_MAP: Record<string, string> = {
      ytmp4: 'ytv',
      video: 'ytv',
      mp4: 'ytv',
      ytmp3: 'yta',
      audio: 'yta',
      voz: 'yta',
      ptt: 'yta',
      musica: 'yta',
      ytsearch: 'yt',
      buscar: 'yt',
      tiktok: 'tt',
      ttv: 'tt',
      tiktokv: 'tt',
      ttimg: 'tt',
      ttfoto: 'tt',
      ttfotos: 'tt',
      tiktokimg: 'tt',
      ttaudio: 'tta',
      tiktoka: 'tta',
      ttvoz: 'tta',
      tw: 'x',
      twitter: 'x',
      xv: 'x',
      ximg: 'x',
      xfoto: 'x',
      xfotos: 'x',
      twv: 'x',
      xaudio: 'xa',
      xvoz: 'xa',
      twa: 'xa',
      twittera: 'xa',
      instagram: 'ig',
      insta: 'ig',
      igv: 'ig',
      igdl: 'ig',
      igimg: 'ig',
      igfoto: 'ig',
      igfotos: 'ig',
      reel: 'ig',
      reels: 'ig',
      igaudio: 'iga',
      igvoz: 'iga',
      instaa: 'iga',
      instaaudio: 'iga',
      reelaudio: 'iga',
      facebook: 'fb',
      fbv: 'fb',
      fbdl: 'fb',
      fbimg: 'fb',
      fbfoto: 'fb',
      fbfotos: 'fb',
      fbreel: 'fb',
      fbaudio: 'fba',
      fbvoz: 'fba',
      facebooka: 'fba',
      spotify: 'sp',
      spdl: 'sp',
      spalbum: 'sp',
      spaudio: 'sp',
      pinterest: 'pin',
      pindl: 'pin',
      pinsearch: 'pin',
      pinbuscar: 'pin',
      perms: 'permisos',
      publico: 'permisos',
    };
    const aliasTarget = ALIAS_MAP[rawTrigger];
    if (aliasTarget) {
      const aliasedCmd = enabledCommands.find((c) => c.trigger.toLowerCase() === aliasTarget);
      if (aliasedCmd) {
        return { cmd: aliasedCmd, args, invokedTrigger: rawTrigger };
      }
      return null;
    }

    // 3. Prefix match mode fallback for custom prefix commands
    const systemSpecialTriggers = new Set(['yt', 'ytv', 'yta', 'play', 'tt', 'tta', 'x', 'xa', 'ig', 'iga', 'fb', 'fba', 'sp', 'pin', 'permisos']);
    const prefixMatch = enabledCommands.find(
      (c) =>
        c.matchMode === 'prefix' &&
        !systemSpecialTriggers.has(c.trigger.toLowerCase()) &&
        rawTrigger.startsWith(c.trigger.toLowerCase())
    );
    if (prefixMatch) {
      return { cmd: prefixMatch, args, invokedTrigger: rawTrigger };
    }

    return null;
  }

  private async handleYouTubeWhatsAppCommand(
    sock: WASocket,
    msg: any,
    remoteJid: string,
    matched: { cmd: BotCommandRecord; args: string; invokedTrigger: string },
    senderName: string,
    senderRaw: string
  ): Promise<void> {
    const settings = sqliteStore.getSettings();
    const prefix = settings.prefix;
    const actionKey = matched.cmd.trigger.toLowerCase();
    const query = matched.args.trim();

    if (!query) {
      const usage = this.renderCommandResponse(matched.cmd, {
        senderName,
        args: '',
        latencyMs: this.lastLatencyMs ?? 1,
      });
      const sent = await sock.sendMessage(remoteJid, { text: usage }, { quoted: msg });
      this.trackSentMessage(sent);
      return;
    }

    const start = performance.now();
    await sock
      .sendMessage(remoteJid, { react: { text: '⏳', key: msg.key } })
      .catch(() => {});

    try {
      if (actionKey === 'yt') {
        await sock.sendPresenceUpdate('composing', remoteJid).catch(() => {});
        const results = await searchYouTube(query, 5);
        if (results.length === 0) {
          const emptyMsg = await sock.sendMessage(
            remoteJid,
            {
              text:
                `⚠️ *Sin resultados* · YouTube\n` +
                `│ No encontré videos para _"${query}"_.`,
            },
            { quoted: msg }
          );
          this.trackSentMessage(emptyMsg);
        } else {
          const lines = results.map(
            (v, idx) =>
              `▸ *${idx + 1}.* ${v.title}\n` +
              `↳ \`${v.timestamp}\` · ${v.author}\n` +
              `↳ ${v.url}`
          );
          const reply =
            `🎬 *Resultados de YouTube*\n` +
            `│ Búsqueda: *${query}*\n` +
            `│ Encontrados: \`${results.length}\`\n` +
            `──────────────\n` +
            lines.join('\n\n') +
            `\n──────────────\n` +
            `• Video MP4: \`${prefix}ytv <enlace>\`\n` +
            `• Nota de voz: \`${prefix}yta <enlace>\``;
          const sent = await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
          this.trackSentMessage(sent);
        }

        const elapsedMs = Math.max(1, Math.round(performance.now() - start));
        this.lastLatencyMs = elapsedMs;
        sqliteStore.incrementCommandUsage(matched.cmd.id);
        sqliteStore.addLog({
          level: 'command',
          source: 'whatsapp',
          command: `${prefix}${matched.invokedTrigger}`,
          sender: `${senderName} (+${senderRaw})`,
          summary: `Búsqueda YouTube "${query}" (${results.length} resultados) en ${elapsedMs} ms`,
          latencyMs: elapsedMs,
        });
        await sock
          .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
          .catch(() => {});
        return;
      }

      if (actionKey === 'ytv') {
        await sock.sendPresenceUpdate('composing', remoteJid).catch(() => {});
        const media = await downloadYouTubeVideo(query);
        try {
          const byteSize = media.sizeBytes ?? media.buffer.length;
          const sizeMb = (byteSize / (1024 * 1024)).toFixed(2);
          const caption = media.asDocument
            ? `📦 *${media.meta.title}*\n` +
              `│ Canal: ${media.meta.author}\n` +
              `│ Duración: \`${media.meta.timestamp}\` · Peso: \`${sizeMb} MB\`\n` +
              `↳ _Enviado como MP4 descargable (supera ${MAX_INLINE_MEDIA_MB} MB para reproducción directa; ábrelo en tu reproductor)._`
            : `🎬 *${media.meta.title}*\n` +
              `│ Canal: ${media.meta.author}\n` +
              `│ Duración: \`${media.meta.timestamp}\` · Peso: \`${sizeMb} MB\``;

          const videoPayload = (
            media.asDocument && media.filePath
              ? {
                  document: { url: media.filePath },
                  mimetype: 'video/mp4',
                  fileName: media.fileName || 'video.mp4',
                  caption,
                  ...(media.jpegThumbnail
                    ? { jpegThumbnail: media.jpegThumbnail.toString('base64') }
                    : {}),
                }
              : {
                  video: media.buffer,
                  mimetype: 'video/mp4',
                  caption,
                  gifPlayback: false,
                  width: media.width,
                  height: media.height,
                  seconds: media.seconds,
                  ...(media.jpegThumbnail
                    ? { jpegThumbnail: media.jpegThumbnail.toString('base64') }
                    : {}),
                }
          ) as unknown as Baileys.AnyMessageContent;

          const endUpload = beginMediaUpload();
          let sent: any;
          try {
            sent = await sock.sendMessage(remoteJid, videoPayload, { quoted: msg });
            this.trackSentMessage(sent);
          } finally {
            try {
              media.cleanup?.();
            } catch (cleanupErr) {
              console.warn('[Storage] error limpiando video de YouTube:', cleanupErr);
            }
            endUpload();
          }

          const elapsedMs = Math.max(1, Math.round(performance.now() - start));
          this.lastLatencyMs = elapsedMs;
          sqliteStore.incrementCommandUsage(matched.cmd.id);
          sqliteStore.addLog({
            level: 'command',
            source: 'whatsapp',
            command: `${prefix}${matched.invokedTrigger}`,
            sender: `${senderName} (+${senderRaw})`,
            summary: `${media.asDocument ? 'MP4 documento' : 'Video nativo'} enviado: "${media.meta.title}" (${sizeMb} MB, ${media.engine})`,
            latencyMs: elapsedMs,
          });
          await sock
            .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
            .catch(() => {});
          return;
        } finally {
          try {
            media.cleanup?.();
          } catch {
            // Already logged above
          }
        }
      }

      // Voice note audio: 'yta' or 'play'
      await sock.sendPresenceUpdate('recording', remoteJid).catch(() => {});
      const voice = await downloadYouTubeVoiceNote(query);

      const audioPayload = {
        audio: voice.buffer,
        ptt: true,
        mimetype: 'audio/ogg; codecs=opus',
        seconds: voice.seconds,
        ...(voice.waveform ? { waveform: voice.waveform } : {}),
      } as unknown as Baileys.AnyMessageContent;

      const sent = await sock.sendMessage(remoteJid, audioPayload, { quoted: msg });
      this.trackSentMessage(sent);

      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const sizeKb = Math.round(voice.buffer.length / 1024);
      this.lastLatencyMs = elapsedMs;
      sqliteStore.incrementCommandUsage(matched.cmd.id);
      sqliteStore.addLog({
        level: 'command',
        source: 'whatsapp',
        command: `${prefix}${matched.invokedTrigger}`,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Nota de voz enviada: "${voice.meta.title}" (${voice.seconds}s, ${sizeKb} KB, ${voice.engine})`,
        latencyMs: elapsedMs,
      });
      await sock
        .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
        .catch(() => {});
    } catch (err: any) {
      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const errorText = err?.message || 'No se pudo procesar el contenido de YouTube.';
      await sock
        .sendMessage(remoteJid, { react: { text: '❌', key: msg.key } })
        .catch(() => {});
      const sentErr = await sock.sendMessage(
        remoteJid,
        { text: this.formatBotError(`${prefix}${matched.invokedTrigger}`, errorText) },
        { quoted: msg }
      );
      this.trackSentMessage(sentErr);

      sqliteStore.addLog({
        level: 'error',
        source: 'whatsapp',
        command: `${prefix}${matched.invokedTrigger}`,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Error en ${prefix}${matched.invokedTrigger} ("${query}"): ${errorText}`,
        latencyMs: elapsedMs,
      });
    } finally {
      await sock.sendPresenceUpdate('paused', remoteJid).catch(() => {});
      this.emitStatus();
    }
  }

  private formatPermissionsSummary(prefix: string, remoteJid?: string): string {
    const s = sqliteStore.getSettings();
    const badge = (v: boolean) => (v ? '✅ `ON`' : '⚠️ `OFF`');
    const isGroup = Boolean(remoteJid && remoteJid.endsWith('@g.us'));
    const groupFilterText =
      s.groupFilterMode === 'only_allowed'
        ? `Solo permitidos (${s.allowedGroups.length})`
        : s.blockedGroups.length > 0
        ? `Todos (${s.blockedGroups.length} bloqueado${s.blockedGroups.length === 1 ? '' : 's'})`
        : 'Todos permitidos';
    const currentGroupLine =
      isGroup && remoteJid
        ? `│ Este grupo: ${badge(sqliteStore.isGroupAllowed(remoteJid, s))}\n`
        : '';
    return (
      `✦ *Permisos del Bot*\n` +
      `│ Otros usuarios: ${badge(s.replyOthers)}\n` +
      `│ Grupos: ${badge(s.replyInGroups)}\n` +
      `│ Filtro grupos: \`${groupFilterText}\`\n` +
      currentGroupLine +
      `│ Chats privados: ${badge(s.replyInPrivate)}\n` +
      `│ Mensajes propios: ${badge(s.replySelf)}\n` +
      `──────────────\n` +
      `▸ *Cambiar* _(solo propietario):_\n` +
      `• \`${prefix}permisos otros on/off\`\n` +
      `• \`${prefix}permisos grupos on/off\`\n` +
      `• \`${prefix}permisos grupo on/off\` _(este grupo)_\n` +
      `• \`${prefix}permisos privado on/off\`\n` +
      `• \`${prefix}permisos propios on/off\`\n` +
      `↳ _Atajo público:_ \`${prefix}publico on/off\``
    );
  }

  private applyPermissionCommand(
    argsRaw: string,
    invokedTrigger: string,
    prefix: string,
    remoteJid?: string
  ): { text: string; changed: boolean } {
    const tokens = argsRaw
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    // Shorthand: !publico on/off
    if (invokedTrigger === 'publico' && tokens.length >= 1) {
      tokens.unshift('otros');
    }

    if (tokens.length === 0) {
      return { text: this.formatPermissionsSummary(prefix, remoteJid), changed: false };
    }

    if (tokens.length < 2) {
      return {
        text:
          `⚠️ *Formato incompleto*\n` +
          `│ Uso: \`${prefix}permisos <alcance> <on|off>\`\n\n` +
          this.formatPermissionsSummary(prefix, remoteJid),
        changed: false,
      };
    }

    const stateToken = tokens[1];
    const value =
      stateToken === 'on' || stateToken === 'si' || stateToken === 'sí' || stateToken === 'activar' || stateToken === '1'
        ? true
        : stateToken === 'off' || stateToken === 'no' || stateToken === 'desactivar' || stateToken === '0'
        ? false
        : null;

    // Per-group toggle for the current chat: !permisos grupo on/off
    if (tokens[0] === 'grupo' || tokens[0] === 'estegrupo') {
      if (!remoteJid || !remoteJid.endsWith('@g.us')) {
        return {
          text: `⚠️ *Solo en grupos*\n│ Ejecuta \`${prefix}permisos grupo on/off\` dentro de un grupo.`,
          changed: false,
        };
      }
      if (value === null) {
        return {
          text:
            `❌ *Opción no válida*\n` +
            `│ Usa: \`${prefix}permisos grupo <on|off>\``,
          changed: false,
        };
      }
      sqliteStore.setGroupPermission(remoteJid, value);
      return {
        text:
          `✅ *Permiso de este grupo actualizado*\n` +
          `│ Estado: \`${value ? 'ON' : 'OFF'}\`\n\n` +
          this.formatPermissionsSummary(prefix, remoteJid),
        changed: true,
      };
    }

    const scopeMap: Record<string, 'replyOthers' | 'replyInGroups' | 'replyInPrivate' | 'replySelf'> = {
      otros: 'replyOthers',
      terceros: 'replyOthers',
      publico: 'replyOthers',
      grupos: 'replyInGroups',
      privado: 'replyInPrivate',
      privados: 'replyInPrivate',
      dm: 'replyInPrivate',
      propios: 'replySelf',
      self: 'replySelf',
    };
    const labelMap: Record<string, string> = {
      replyOthers: 'Responder a otros',
      replyInGroups: 'Responder en grupos',
      replyInPrivate: 'Responder en privados',
      replySelf: 'Responder mensajes propios',
    };

    const key = scopeMap[tokens[0]];

    if (!key || value === null) {
      return {
        text:
          `❌ *Opción no válida*\n` +
          `│ Usa: \`${prefix}permisos <otros|grupos|grupo|privado|propios> <on|off>\``,
        changed: false,
      };
    }

    sqliteStore.updateSettings({ [key]: value });
    return {
      text:
        `✅ *Permiso actualizado*\n` +
        `│ ${labelMap[key]}: \`${value ? 'ON' : 'OFF'}\`\n\n` +
        this.formatPermissionsSummary(prefix, remoteJid),
      changed: true,
    };
  }

  private async sendMediaCarouselCards(
    sock: WASocket,
    msg: any,
    remoteJid: string,
    opts: {
      platform: 'TikTok' | 'X' | 'Instagram' | 'Facebook' | 'Pinterest';
      postUrl: string;
      title: string;
      author: string;
      items: Array<{
        index: number;
        mediaType: 'image' | 'video';
        isGif?: boolean;
        buffer: Buffer;
        filePath?: string;
        fileName?: string;
        sizeBytes?: number;
        asDocument?: boolean;
        cleanup?: () => void;
        mimetype: string;
        width?: number;
        height?: number;
        seconds?: number;
        jpegThumbnail?: Buffer;
      }>;
    }
  ): Promise<'carousel' | 'media'> {
    try {
      const total = opts.items.length;
      const liveCount = opts.items.filter((item) => item.mediaType === 'video').length;
      const staticCount = total - liveCount;
      const cleanTitle = opts.title.replace(/\s+/g, ' ').trim().slice(0, 120);
      const buttonLabel = `Ver en ${opts.platform}`;
      const tag = `[${opts.platform}]`;

      const summaryNoun =
        liveCount === total
          ? `${total} videos${opts.platform === 'TikTok' ? ' animados' : ''}`
          : liveCount > 0
          ? `${liveCount} videos${opts.platform === 'TikTok' ? ' animados' : ''} y ${staticCount} fotos`
          : `${total} fotos`;

      const sendSingleSlide = async (
        item: (typeof opts.items)[number],
        caption: string,
        quoteMsg: any | undefined,
        cleanupAfterSend = false
      ) => {
        const payload =
          item.mediaType === 'video' && item.asDocument && item.filePath
            ? {
                document: { url: item.filePath },
                mimetype: 'video/mp4',
                fileName: item.fileName || `${opts.platform.toLowerCase()}-${item.index}.mp4`,
                caption,
                ...(item.jpegThumbnail
                  ? { jpegThumbnail: item.jpegThumbnail.toString('base64') }
                  : {}),
              }
            : item.mediaType === 'video'
            ? {
                video: item.buffer,
                mimetype: 'video/mp4',
                caption,
                gifPlayback: Boolean(item.isGif),
                ...(item.width ? { width: item.width } : {}),
                ...(item.height ? { height: item.height } : {}),
                ...(item.seconds ? { seconds: item.seconds } : {}),
                ...(item.jpegThumbnail
                  ? { jpegThumbnail: item.jpegThumbnail.toString('base64') }
                  : {}),
              }
            : {
                image: item.buffer,
                mimetype: item.mimetype,
                caption,
              };
        const endUpload = beginMediaUpload();
        try {
          const sent = await sock.sendMessage(
            remoteJid,
            payload as unknown as Baileys.AnyMessageContent,
            quoteMsg ? { quoted: quoteMsg } : undefined
          );
          this.trackSentMessage(sent);
        } finally {
          if (cleanupAfterSend) {
            try {
              item.cleanup?.();
            } catch (cleanupErr) {
              console.warn(`${tag} error limpiando temporal item #${item.index}:`, cleanupErr);
            }
          }
          endUpload();
        }
      };

      // Single slide -> send directly as native WhatsApp video/GIF, MP4 document (if > 55 MB), or image
      if (total === 1) {
        const item = opts.items[0];
        const byteSize = item.sizeBytes ?? item.buffer.length;
        const sizeMb = (byteSize / (1024 * 1024)).toFixed(2);
        const specs: string[] = [];
        if (item.width && item.height) specs.push(`\`${item.width}×${item.height}\``);
        if (item.seconds) specs.push(`\`${item.seconds}s\``);
        specs.push(`\`${sizeMb} MB\``);

        const isDoc = item.mediaType === 'video' && Boolean(item.asDocument && item.filePath);
        const typeIcon = isDoc ? '📦' : item.mediaType === 'video' ? '🎬' : '🖼️';
        const caption =
          `${typeIcon} *${cleanTitle}*\n` +
          `│ Autor: ${opts.author} · _${opts.platform}_\n` +
          `│ Info: ${specs.join(' · ')}` +
          (isDoc
            ? `\n↳ _Enviado como MP4 descargable (supera ${MAX_INLINE_MEDIA_MB} MB para reproducción directa; ábrelo en tu reproductor)._`
            : '');

        await sendSingleSlide(item, caption, msg, true);
        return 'media';
      }

      const hasAnyDoc = opts.items.some((item) => item.asDocument && item.filePath);
      const MAX_CARDS_PER_CAROUSEL = 10; // WhatsApp hard limit per carouselMessage
      const chunks: Array<typeof opts.items> = [];
      for (let i = 0; i < opts.items.length; i += MAX_CARDS_PER_CAROUSEL) {
        chunks.push(opts.items.slice(i, i + MAX_CARDS_PER_CAROUSEL));
      }

      const totalParts = chunks.length;
      const hscrollCardType =
        baileysNS.proto?.Message?.InteractiveMessage?.CarouselMessage?.CarouselCardType
          ?.HSCROLL_CARDS ?? 1;
      let sentSlideCount = 0;

      if (!hasAnyDoc) {
        try {
          for (let partIdx = 0; partIdx < totalParts; partIdx++) {
            const chunk = chunks[partIdx];
            // A single-card trailing batch is sent cleanly as a regular video/image (carousels require >=2 cards)
            if (chunk.length === 1) {
              const single = chunk[0];
              const icon = single.mediaType === 'video' ? '🎬' : '🖼️';
              const label = single.mediaType === 'video' ? 'Video' : 'Foto';
              await sendSingleSlide(
                single,
                `${icon} *${cleanTitle}*\n` +
                  `│ ${opts.author} · _${opts.platform}_\n` +
                  `↳ ${label} \`${single.index}/${total}\``,
                msg
              );
              sentSlideCount += 1;
              console.log(
                `${tag} carousel trailing ${single.mediaType} OK part=${partIdx + 1}/${totalParts} slide=${single.index}/${total}`
              );
              continue;
            }

            const partLabel =
              totalParts > 1 ? ` (parte ${partIdx + 1}/${totalParts})` : '';
            const chunkLiveCount = chunk.filter((x) => x.mediaType === 'video').length;

            // Native Baileys 7.2.0 interactive.carousel API ensures sendMessage attaches
            // the mandatory <biz><interactive type="native_flow"> stanza node automatically.
            const carouselPayload = {
              interactive: {
                body:
                  `📦 *${cleanTitle}*\n` +
                  `│ ${opts.author} · _${opts.platform}_\n` +
                  `│ Contenido: ${summaryNoun}${partLabel}`,
                footer: `▸ Desliza para ver más · ${opts.platform}`,
                carousel: {
                  cardType: hscrollCardType,
                  messageVersion: 1,
                  cards: chunk.map((item) => ({
                    header:
                      item.mediaType === 'video'
                        ? {
                            title: `🎬 ${item.isGif ? 'GIF' : 'Video'} ${item.index}/${total}`,
                            video: item.buffer,
                          }
                        : {
                            title: `🖼️ Foto ${item.index}/${total}`,
                            image: item.buffer,
                          },
                    body: cleanTitle || opts.author,
                    buttons: [
                      {
                        type: 'cta_url' as const,
                        text: buttonLabel,
                        url: opts.postUrl,
                        merchantUrl: opts.postUrl,
                      },
                    ],
                  })),
                },
              },
            } as unknown as Baileys.AnyMessageContent;

            const endCarouselUpload = beginMediaUpload();
            let sent: any;
            try {
              sent = await sock.sendMessage(remoteJid, carouselPayload, { quoted: msg });
              this.trackSentMessage(sent);
            } finally {
              endCarouselUpload();
            }
            sentSlideCount += chunk.length;
            console.log(
              `${tag} carousel OK part=${partIdx + 1}/${totalParts} cards=${chunk.length} videos=${chunkLiveCount} photos=${chunk.length - chunkLiveCount}`
            );
          }
          return 'carousel';
        } catch (carouselErr: any) {
          console.warn(
            `${tag} carousel fallo -> fallback archivos:`,
            carouselErr?.message || carouselErr
          );
        }
      }

      // Fallback (or oversized document item): send remaining slides sequentially without duplicates
      const remaining = opts.items.slice(sentSlideCount);
      for (let i = 0; i < remaining.length; i++) {
        const item = remaining[i];
        const isDoc = item.mediaType === 'video' && Boolean(item.asDocument && item.filePath);
        const icon = isDoc ? '📦' : item.mediaType === 'video' ? '🎬' : '🖼️';
        const label = item.mediaType === 'video' ? (item.isGif ? 'GIF' : isDoc ? 'MP4 archivo' : 'Video') : 'Foto';
        const caption =
          sentSlideCount === 0 && i === 0
            ? `${icon} *${cleanTitle}*\n` +
              `│ ${opts.author} · _${opts.platform}_\n` +
              `↳ ${label} \`${item.index}/${total}\``
            : `${icon} ${label} \`${item.index}/${total}\``;
        await sendSingleSlide(item, caption, sentSlideCount === 0 && i === 0 ? msg : undefined, true);
      }
      console.log(`${tag} fallback archivos OK count=${remaining.length}`);
      return 'media';
    } finally {
      for (const item of opts.items) {
        try {
          item.cleanup?.();
        } catch (cleanupErr) {
          console.warn('[Storage] error limpiando temporal residual:', cleanupErr);
        }
      }
    }
  }

  private async sendTikTokCarouselCards(
    sock: WASocket,
    msg: any,
    remoteJid: string,
    photos: DownloadedTikTokPhotos
  ): Promise<'carousel' | 'media'> {
    return this.sendMediaCarouselCards(sock, msg, remoteJid, {
      platform: 'TikTok',
      postUrl: photos.meta.url,
      title: photos.meta.title,
      author: photos.meta.author,
      items: photos.images,
    });
  }

  private async handleInstagramWhatsAppCommand(
    sock: WASocket,
    msg: any,
    remoteJid: string,
    matched: { cmd: BotCommandRecord; args: string; invokedTrigger: string },
    senderName: string,
    senderRaw: string
  ): Promise<void> {
    const settings = sqliteStore.getSettings();
    const prefix = settings.prefix;
    const actionKey = matched.cmd.trigger.toLowerCase();
    const inputUrl = matched.args.trim();

    if (!inputUrl) {
      const usage = this.renderCommandResponse(matched.cmd, {
        senderName,
        args: '',
        latencyMs: this.lastLatencyMs ?? 1,
      });
      const sent = await sock.sendMessage(remoteJid, { text: usage }, { quoted: msg });
      this.trackSentMessage(sent);
      return;
    }

    const start = performance.now();
    await sock
      .sendMessage(remoteJid, { react: { text: '⏳', key: msg.key } })
      .catch(() => {});

    try {
      if (actionKey === 'ig') {
        await sock.sendPresenceUpdate('composing', remoteJid).catch(() => {});
        const media: DownloadedInstagramPost = await downloadInstagramMedia(inputUrl);
        const deliveryMode = await this.sendMediaCarouselCards(sock, msg, remoteJid, {
          platform: 'Instagram',
          postUrl: media.meta.url,
          title: media.meta.title,
          author: media.meta.author,
          items: media.items,
        });

        const elapsedMs = Math.max(1, Math.round(performance.now() - start));
        this.lastLatencyMs = elapsedMs;
        sqliteStore.incrementCommandUsage(matched.cmd.id);
        sqliteStore.addLog({
          level: 'command',
          source: 'whatsapp',
          command: `${prefix}${matched.invokedTrigger}`,
          sender: `${senderName} (+${senderRaw})`,
          summary: `Instagram media (${media.items.length}: ${media.meta.videosCount} videos, ${media.meta.photosCount} fotos) enviado como ${deliveryMode === 'carousel' ? 'carrusel horizontal' : 'nativo'} (${media.engine})`,
          latencyMs: elapsedMs,
        });
        await sock
          .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
          .catch(() => {});
        return;
      }

      // Audio voice note: 'iga'
      await sock.sendPresenceUpdate('recording', remoteJid).catch(() => {});
      const voice = await downloadInstagramVoiceNote(inputUrl);

      const audioPayload = {
        audio: voice.buffer,
        ptt: true,
        mimetype: 'audio/ogg; codecs=opus',
        seconds: voice.seconds,
        ...(voice.waveform ? { waveform: voice.waveform } : {}),
      } as unknown as Baileys.AnyMessageContent;

      const sent = await sock.sendMessage(remoteJid, audioPayload, { quoted: msg });
      this.trackSentMessage(sent);

      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const sizeKb = Math.round(voice.buffer.length / 1024);
      this.lastLatencyMs = elapsedMs;
      sqliteStore.incrementCommandUsage(matched.cmd.id);
      sqliteStore.addLog({
        level: 'command',
        source: 'whatsapp',
        command: `${prefix}${matched.invokedTrigger}`,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Instagram nota de voz enviada: "${voice.meta.title}" (${voice.seconds}s, ${sizeKb} KB, ${voice.engine})`,
        latencyMs: elapsedMs,
      });
      await sock
        .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
        .catch(() => {});
    } catch (err: any) {
      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const errorText = err?.message || 'No se pudo procesar el enlace de Instagram.';
      await sock
        .sendMessage(remoteJid, { react: { text: '❌', key: msg.key } })
        .catch(() => {});
      const sentErr = await sock.sendMessage(
        remoteJid,
        { text: this.formatBotError(`${prefix}${matched.invokedTrigger}`, errorText) },
        { quoted: msg }
      );
      this.trackSentMessage(sentErr);

      sqliteStore.addLog({
        level: 'error',
        source: 'whatsapp',
        command: `${prefix}${matched.invokedTrigger}`,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Error en ${prefix}${matched.invokedTrigger}: ${errorText}`,
        latencyMs: elapsedMs,
      });
    } finally {
      await sock.sendPresenceUpdate('paused', remoteJid).catch(() => {});
      this.emitStatus();
    }
  }

  private async handleFacebookWhatsAppCommand(
    sock: WASocket,
    msg: any,
    remoteJid: string,
    matched: { cmd: BotCommandRecord; args: string; invokedTrigger: string },
    senderName: string,
    senderRaw: string
  ): Promise<void> {
    const settings = sqliteStore.getSettings();
    const prefix = settings.prefix;
    const actionKey = matched.cmd.trigger.toLowerCase();
    const inputUrl = matched.args.trim();

    if (!inputUrl) {
      const usage = this.renderCommandResponse(matched.cmd, {
        senderName,
        args: '',
        latencyMs: this.lastLatencyMs ?? 1,
      });
      const sent = await sock.sendMessage(remoteJid, { text: usage }, { quoted: msg });
      this.trackSentMessage(sent);
      return;
    }

    const start = performance.now();
    await sock
      .sendMessage(remoteJid, { react: { text: '⏳', key: msg.key } })
      .catch(() => {});

    try {
      if (actionKey === 'fb') {
        await sock.sendPresenceUpdate('composing', remoteJid).catch(() => {});
        const media: DownloadedFacebookPost = await downloadFacebookMedia(inputUrl);
        const deliveryMode = await this.sendMediaCarouselCards(sock, msg, remoteJid, {
          platform: 'Facebook',
          postUrl: media.meta.url,
          title: media.meta.title,
          author: media.meta.author,
          items: media.items,
        });

        const elapsedMs = Math.max(1, Math.round(performance.now() - start));
        this.lastLatencyMs = elapsedMs;
        sqliteStore.incrementCommandUsage(matched.cmd.id);
        sqliteStore.addLog({
          level: 'command',
          source: 'whatsapp',
          command: `${prefix}${matched.invokedTrigger}`,
          sender: `${senderName} (+${senderRaw})`,
          summary: `Facebook media (${media.items.length}: ${media.meta.videosCount} videos, ${media.meta.photosCount} fotos) enviado como ${deliveryMode === 'carousel' ? 'carrusel horizontal' : 'nativo'} (${media.engine})`,
          latencyMs: elapsedMs,
        });
        await sock
          .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
          .catch(() => {});
        return;
      }

      // Audio voice note: 'fba'
      await sock.sendPresenceUpdate('recording', remoteJid).catch(() => {});
      const voice = await downloadFacebookVoiceNote(inputUrl);

      const audioPayload = {
        audio: voice.buffer,
        ptt: true,
        mimetype: 'audio/ogg; codecs=opus',
        seconds: voice.seconds,
        ...(voice.waveform ? { waveform: voice.waveform } : {}),
      } as unknown as Baileys.AnyMessageContent;

      const sent = await sock.sendMessage(remoteJid, audioPayload, { quoted: msg });
      this.trackSentMessage(sent);

      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const sizeKb = Math.round(voice.buffer.length / 1024);
      this.lastLatencyMs = elapsedMs;
      sqliteStore.incrementCommandUsage(matched.cmd.id);
      sqliteStore.addLog({
        level: 'command',
        source: 'whatsapp',
        command: `${prefix}${matched.invokedTrigger}`,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Facebook nota de voz enviada: "${voice.meta.title}" (${voice.seconds}s, ${sizeKb} KB, ${voice.engine})`,
        latencyMs: elapsedMs,
      });
      await sock
        .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
        .catch(() => {});
    } catch (err: any) {
      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const errorText = err?.message || 'No se pudo procesar el enlace de Facebook.';
      await sock
        .sendMessage(remoteJid, { react: { text: '❌', key: msg.key } })
        .catch(() => {});
      const sentErr = await sock.sendMessage(
        remoteJid,
        { text: this.formatBotError(`${prefix}${matched.invokedTrigger}`, errorText) },
        { quoted: msg }
      );
      this.trackSentMessage(sentErr);

      sqliteStore.addLog({
        level: 'error',
        source: 'whatsapp',
        command: `${prefix}${matched.invokedTrigger}`,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Error en ${prefix}${matched.invokedTrigger}: ${errorText}`,
        latencyMs: elapsedMs,
      });
    } finally {
      await sock.sendPresenceUpdate('paused', remoteJid).catch(() => {});
      this.emitStatus();
    }
  }

  private getSpotifySessionKey(remoteJid: string, senderRaw: string): string {
    return `${remoteJid}::${senderRaw}`;
  }

  private getActiveSpotifyAlbumSession(sessionKey: string): {
    kind: 'album' | 'search';
    title: string;
    tracks: SpotifyTrackItem[];
    album?: SpotifyAlbumMeta;
    query?: string;
    source?: 'spotify-api' | 'catalog-fallback';
    expiresAt: number;
  } | null {
    const now = Date.now();
    // Lazy TTL sweep
    for (const [key, entry] of this.spotifyAlbumSessions.entries()) {
      if (entry.expiresAt <= now) {
        this.spotifyAlbumSessions.delete(key);
      }
    }
    return this.spotifyAlbumSessions.get(sessionKey) || null;
  }

  private async sendSpotifyTrackVoiceNote(
    sock: WASocket,
    msg: any,
    remoteJid: string,
    track: SpotifyTrackItem,
    headerText: string,
    coverBuf?: Buffer
  ): Promise<{ seconds: number; sizeKb: number; engine: string; matchedTitle: string }> {
    if (coverBuf) {
      const sentInfo = await sock.sendMessage(
        remoteJid,
        { image: coverBuf, caption: headerText },
        { quoted: msg }
      );
      this.trackSentMessage(sentInfo);
    } else {
      const sentInfo = await sock.sendMessage(remoteJid, { text: headerText }, { quoted: msg });
      this.trackSentMessage(sentInfo);
    }

    await sock.sendPresenceUpdate('recording', remoteJid).catch(() => {});
    const downloaded = await downloadSpotifyTrackAudio(track);
    const audioPayload = {
      audio: downloaded.voice.buffer,
      ptt: true,
      mimetype: 'audio/ogg; codecs=opus',
      seconds: downloaded.voice.seconds,
      ...(downloaded.voice.waveform ? { waveform: downloaded.voice.waveform } : {}),
    } as unknown as Baileys.AnyMessageContent;

    const sentAudio = await sock.sendMessage(remoteJid, audioPayload, { quoted: msg });
    this.trackSentMessage(sentAudio);
    return {
      seconds: downloaded.voice.seconds,
      sizeKb: Math.round(downloaded.voice.buffer.length / 1024),
      engine: downloaded.voice.engine,
      matchedTitle: downloaded.matchedYouTube.title,
    };
  }

  private async downloadAndSendSpotifyAlbumSelection(
    sock: WASocket,
    msg: any,
    remoteJid: string,
    cmd: BotCommandRecord,
    invokedLabel: string,
    senderName: string,
    senderRaw: string,
    sessionKey: string,
    session: {
      kind: 'album' | 'search';
      title: string;
      tracks: SpotifyTrackItem[];
      album?: SpotifyAlbumMeta;
      query?: string;
      source?: 'spotify-api' | 'catalog-fallback';
      expiresAt: number;
    },
    rawSelection: string
  ): Promise<void> {
    const settings = sqliteStore.getSettings();
    const prefix = settings.prefix;

    if (this.spotifyBusySessions.has(sessionKey)) {
      const sentBusy = await sock.sendMessage(
        remoteJid,
        {
          text:
            `⏳ *Descarga en curso*\n` +
            `│ Todavía estoy procesando tu tanda anterior de Spotify.\n` +
            `↳ _Espera a que termine antes de pedir más._`,
        },
        { quoted: msg }
      );
      this.trackSentMessage(sentBusy);
      return;
    }

    const totalTracks = session.tracks.length;
    let parsedSel: { selected: number[]; invalid: number[]; truncated: boolean };
    try {
      parsedSel = parseTrackSelection(rawSelection, totalTracks, SPOTIFY_MAX_ALBUM_BATCH);
    } catch (err: any) {
      const sentErr = await sock.sendMessage(
        remoteJid,
        { text: this.formatBotError(`${prefix}sp`, `${err?.message || 'Selección inválida.'} Ejemplo: 1, 3, 5 (máx. ${SPOTIFY_MAX_ALBUM_BATCH}).`) },
        { quoted: msg }
      );
      this.trackSentMessage(sentErr);
      return;
    }

    if (parsedSel.selected.length === 0) {
      const sentNone = await sock.sendMessage(
        remoteJid,
        {
          text:
            `⚠️ *Números fuera de rango*\n` +
            `│ La lista va del \`1\` al \`${totalTracks}\`.\n` +
            `↳ Ver de nuevo: \`${prefix}sp lista\``,
        },
        { quoted: msg }
      );
      this.trackSentMessage(sentNone);
      return;
    }

    // Refresh session TTL so user can pick again after this batch
    this.spotifyAlbumSessions.set(sessionKey, {
      ...session,
      expiresAt: Date.now() + SPOTIFY_SESSION_TTL_MS,
    });

    const start = performance.now();
    this.spotifyBusySessions.add(sessionKey);
    await sock
      .sendMessage(remoteJid, { react: { text: '⏳', key: msg.key } })
      .catch(() => {});

    try {
      const notes: string[] = [];
      if (parsedSel.truncated) {
        notes.push(`⚠️ Límite aplicado: primeras ${SPOTIFY_MAX_ALBUM_BATCH} pistas.`);
      }
      if (parsedSel.invalid.length > 0) {
        notes.push(`⚠️ Omitidas (fuera de rango): ${parsedSel.invalid.join(', ')}.`);
      }

      const queueText =
        `📥 *Descargando tanda (${parsedSel.selected.length})*\n` +
        `│ Lista: *${session.title}*\n` +
        `│ Modo: _una pista a la vez (PTT)_` +
        (notes.length > 0 ? `\n${notes.map((n) => `↳ _${n}_`).join('\n')}` : '');
      const sentQueue = await sock.sendMessage(remoteJid, { text: queueText }, { quoted: msg });
      this.trackSentMessage(sentQueue);

      let okCount = 0;
      const failed: string[] = [];

      // Download strictly sequentially to protect CPU/RAM and rate limits
      for (const trackNum of parsedSel.selected) {
        const track = session.tracks.find((t) => t.index === trackNum);
        if (!track) continue;
        const durText = track.durationSeconds > 0 ? ` · \`${formatSpotifyDuration(track.durationSeconds)}\`` : '';
        const header =
          `🎵 *${track.index}. ${track.title}*\n` +
          `↳ ${track.artists}${durText}`;
        try {
          await this.sendSpotifyTrackVoiceNote(sock, msg, remoteJid, track, header);
          okCount++;
        } catch (err: any) {
          failed.push(`▸ ${track.index}. ${track.title}\n  ↳ _${err?.message || 'error'}_`);
        }
      }

      const summaryIcon = okCount === parsedSel.selected.length ? '✅' : okCount > 0 ? '⚠️' : '❌';
      const doneLines = [
        `${summaryIcon} *Tanda finalizada*\n` +
          `│ Lista: *${session.title}*\n` +
          `│ Enviadas: \`${okCount}/${parsedSel.selected.length}\``,
      ];
      if (failed.length > 0) {
        doneLines.push(`⚠️ *No se pudieron descargar:*\n${failed.join('\n')}`);
      }
      doneLines.push(
        `▸ _Seguir eligiendo:_ \`2, 4\`\n` +
        `↳ Ver lista: \`${prefix}sp lista\` · Cerrar: \`${prefix}sp cancelar\``
      );
      const sentDone = await sock.sendMessage(
        remoteJid,
        { text: doneLines.join('\n\n') },
        { quoted: msg }
      );
      this.trackSentMessage(sentDone);

      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      this.lastLatencyMs = elapsedMs;
      sqliteStore.incrementCommandUsage(cmd.id);
      sqliteStore.addLog({
        level: failed.length > 0 && okCount === 0 ? 'error' : failed.length > 0 ? 'warn' : 'command',
        source: 'whatsapp',
        command: invokedLabel,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Spotify ${session.kind} "${session.title}": ${okCount}/${parsedSel.selected.length} pistas enviadas (${parsedSel.selected.join(', ')})`,
        latencyMs: elapsedMs,
      });

      await sock
        .sendMessage(remoteJid, { react: { text: okCount > 0 ? '✅' : '❌', key: msg.key } })
        .catch(() => {});
    } catch (err: any) {
      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const errorText = err?.message || 'Error al descargar las canciones del álbum.';
      await sock
        .sendMessage(remoteJid, { react: { text: '❌', key: msg.key } })
        .catch(() => {});
      const sentErr = await sock.sendMessage(
        remoteJid,
        { text: this.formatBotError(invokedLabel, errorText) },
        { quoted: msg }
      );
      this.trackSentMessage(sentErr);
      sqliteStore.addLog({
        level: 'error',
        source: 'whatsapp',
        command: invokedLabel,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Error en ${invokedLabel}: ${errorText}`,
        latencyMs: elapsedMs,
      });
    } finally {
      this.spotifyBusySessions.delete(sessionKey);
      await sock.sendPresenceUpdate('paused', remoteJid).catch(() => {});
      this.emitStatus();
    }
  }

  private async handleSpotifyWhatsAppCommand(
    sock: WASocket,
    msg: any,
    remoteJid: string,
    matched: { cmd: BotCommandRecord; args: string; invokedTrigger: string },
    senderName: string,
    senderRaw: string
  ): Promise<void> {
    const settings = sqliteStore.getSettings();
    const prefix = settings.prefix;
    const rawArg = matched.args.trim();
    const sessionKey = this.getSpotifySessionKey(remoteJid, senderRaw);
    const invokedLabel = `${prefix}${matched.invokedTrigger}`;

    if (!rawArg) {
      const usage = this.renderCommandResponse(matched.cmd, {
        senderName,
        args: '',
        latencyMs: this.lastLatencyMs ?? 1,
      });
      const sent = await sock.sendMessage(remoteJid, { text: usage }, { quoted: msg });
      this.trackSentMessage(sent);
      return;
    }

    const lowerArg = rawArg.toLowerCase();

    if (lowerArg === 'estado' || lowerArg === 'cookies' || lowerArg === 'status') {
      const cs = getSpotifyCookieStatus();
      const text =
        `✦ *Estado de Spotify*\n` +
        `│ Cookies: ${cs.configured ? `✅ Detectadas (\`${cs.source}\`)` : '⚠️ Sin cookies (respaldo público)'}\n` +
        `│ Sesión \`sp_dc\`: ${cs.hasSpDc ? '✅ Presente' : '⚠️ No detectada'}\n` +
        `│ Audio directo: ❌ Bloqueado por Widevine DRM\n` +
        `│ Motor de audio: 🎵 YouTube / YouTube Music`;
      const sent = await sock.sendMessage(remoteJid, { text }, { quoted: msg });
      this.trackSentMessage(sent);
      return;
    }

    if (lowerArg === 'cancelar' || lowerArg === 'cancel') {
      const existed = this.spotifyAlbumSessions.delete(sessionKey);
      const sent = await sock.sendMessage(
        remoteJid,
        {
          text: existed
            ? '✅ *Selección cerrada*\n│ Lista de Spotify descartada.'
            : '⚠️ *Sin lista activa*\n│ No tienes ningún álbum o búsqueda pendiente.',
        },
        { quoted: msg }
      );
      this.trackSentMessage(sent);
      return;
    }

    if (lowerArg === 'lista' || lowerArg === 'list') {
      const active = this.getActiveSpotifyAlbumSession(sessionKey);
      if (!active) {
        const sent = await sock.sendMessage(
          remoteJid,
          {
            text:
              `⚠️ *Sin lista activa*\n` +
              `│ Envía \`${prefix}sp <enlace o búsqueda>\` primero.`,
          },
          { quoted: msg }
        );
        this.trackSentMessage(sent);
        return;
      }
      this.spotifyAlbumSessions.set(sessionKey, {
        ...active,
        expiresAt: Date.now() + SPOTIFY_SESSION_TTL_MS,
      });
      const listText =
        active.kind === 'album' && active.album
          ? formatSpotifyAlbumList(active.album, prefix)
          : formatSpotifySearchList(active.query || active.title, active.tracks, prefix, active.source || 'catalog-fallback');
      const sent = await sock.sendMessage(remoteJid, { text: listText }, { quoted: msg });
      this.trackSentMessage(sent);
      return;
    }

    // Comma-separated track numbers for active album or search session
    if (/^\d{1,3}(?:\s*,\s*\d{1,3})*$/.test(rawArg)) {
      const active = this.getActiveSpotifyAlbumSession(sessionKey);
      if (!active) {
        const sent = await sock.sendMessage(
          remoteJid,
          {
            text:
              `⚠️ *Sin lista activa*\n` +
              `│ Envía \`${prefix}sp <enlace o búsqueda>\` primero.`,
          },
          { quoted: msg }
        );
        this.trackSentMessage(sent);
        return;
      }
      await this.downloadAndSendSpotifyAlbumSelection(
        sock,
        msg,
        remoteJid,
        matched.cmd,
        invokedLabel,
        senderName,
        senderRaw,
        sessionKey,
        active,
        rawArg
      );
      return;
    }

    const start = performance.now();
    await sock
      .sendMessage(remoteJid, { react: { text: '⏳', key: msg.key } })
      .catch(() => {});

    try {
      await sock.sendPresenceUpdate('composing', remoteJid).catch(() => {});

      // Case A: Explicit album search ("!sp album <query>")
      if (/^album\s+/i.test(rawArg) && !isSpotifyUrl(rawArg)) {
        const albumQuery = rawArg.replace(/^album\s+/i, '').trim();
        const found = await searchAndResolveSpotifyAlbum(albumQuery);
        const meta = found.album;
        this.spotifyAlbumSessions.set(sessionKey, {
          kind: 'album',
          title: meta.title,
          tracks: meta.tracks,
          album: meta,
          source: found.source,
          expiresAt: Date.now() + SPOTIFY_SESSION_TTL_MS,
        });
        const listText = formatSpotifyAlbumList(meta, prefix);
        const coverBuf = await downloadSpotifyCover(meta.coverUrl);
        if (coverBuf) {
          const sentCover = await sock.sendMessage(remoteJid, { image: coverBuf, caption: listText }, { quoted: msg });
          this.trackSentMessage(sentCover);
        } else {
          const sentList = await sock.sendMessage(remoteJid, { text: listText }, { quoted: msg });
          this.trackSentMessage(sentList);
        }
        const elapsedMs = Math.max(1, Math.round(performance.now() - start));
        this.lastLatencyMs = elapsedMs;
        sqliteStore.incrementCommandUsage(matched.cmd.id);
        sqliteStore.addLog({
          level: 'command',
          source: 'whatsapp',
          command: invokedLabel,
          sender: `${senderName} (+${senderRaw})`,
          summary: `Spotify búsqueda álbum "${meta.title}" (${meta.totalTracks} canciones, ${found.source})`,
          latencyMs: elapsedMs,
        });
        await sock.sendMessage(remoteJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
        return;
      }

      // Case B: Free-text track search ("!sp <canción o artista>")
      if (!isSpotifyUrl(rawArg)) {
        const found = await searchSpotifyTracks(rawArg, 8);
        this.spotifyAlbumSessions.set(sessionKey, {
          kind: 'search',
          title: found.query,
          query: found.query,
          tracks: found.tracks,
          source: found.source,
          expiresAt: Date.now() + SPOTIFY_SESSION_TTL_MS,
        });
        const listText = formatSpotifySearchList(found.query, found.tracks, prefix, found.source);
        const sentList = await sock.sendMessage(remoteJid, { text: listText }, { quoted: msg });
        this.trackSentMessage(sentList);

        const elapsedMs = Math.max(1, Math.round(performance.now() - start));
        this.lastLatencyMs = elapsedMs;
        sqliteStore.incrementCommandUsage(matched.cmd.id);
        sqliteStore.addLog({
          level: 'command',
          source: 'whatsapp',
          command: invokedLabel,
          sender: `${senderName} (+${senderRaw})`,
          summary: `Spotify búsqueda "${found.query}" (${found.tracks.length} resultados, ${found.source})`,
          latencyMs: elapsedMs,
        });
        await sock.sendMessage(remoteJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
        return;
      }

      // Case C: Official Spotify track or album URL
      const meta = await resolveSpotifyMeta(rawArg);

      if (meta.kind === 'album') {
        this.spotifyAlbumSessions.set(sessionKey, {
          kind: 'album',
          title: meta.title,
          tracks: meta.tracks,
          album: meta,
          expiresAt: Date.now() + SPOTIFY_SESSION_TTL_MS,
        });
        const listText = formatSpotifyAlbumList(meta, prefix);
        const coverBuf = await downloadSpotifyCover(meta.coverUrl);
        if (coverBuf) {
          const sentCover = await sock.sendMessage(
            remoteJid,
            { image: coverBuf, caption: listText },
            { quoted: msg }
          );
          this.trackSentMessage(sentCover);
        } else {
          const sentList = await sock.sendMessage(remoteJid, { text: listText }, { quoted: msg });
          this.trackSentMessage(sentList);
        }

        const elapsedMs = Math.max(1, Math.round(performance.now() - start));
        this.lastLatencyMs = elapsedMs;
        sqliteStore.incrementCommandUsage(matched.cmd.id);
        sqliteStore.addLog({
          level: 'command',
          source: 'whatsapp',
          command: invokedLabel,
          sender: `${senderName} (+${senderRaw})`,
          summary: `Spotify álbum escaneado: "${meta.title}" — ${meta.artists} (${meta.totalTracks} canciones)`,
          latencyMs: elapsedMs,
        });
        await sock
          .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
          .catch(() => {});
        return;
      }

      // Single track
      const track = meta.track;
      const durText = track.durationSeconds > 0 ? ` · \`${formatSpotifyDuration(track.durationSeconds)}\`` : '';
      const header =
        `🎵 *${track.title}*\n` +
        `│ Artista: ${track.artists}${durText}\n` +
        `↳ _Preparando nota de voz (PTT)..._`;
      const coverBuf = await downloadSpotifyCover(track.coverUrl);
      const info = await this.sendSpotifyTrackVoiceNote(sock, msg, remoteJid, track, header, coverBuf);

      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      this.lastLatencyMs = elapsedMs;
      sqliteStore.incrementCommandUsage(matched.cmd.id);
      sqliteStore.addLog({
        level: 'command',
        source: 'whatsapp',
        command: invokedLabel,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Spotify canción enviada: "${track.title}" - ${track.artists} (${info.seconds}s, ${info.sizeKb} KB, ${info.engine})`,
        latencyMs: elapsedMs,
      });
      await sock
        .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
        .catch(() => {});
    } catch (err: any) {
      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const errorText = err?.message || 'No se pudo procesar la solicitud de Spotify.';
      await sock
        .sendMessage(remoteJid, { react: { text: '❌', key: msg.key } })
        .catch(() => {});
      const sentErr = await sock.sendMessage(
        remoteJid,
        { text: this.formatBotError(invokedLabel, errorText) },
        { quoted: msg }
      );
      this.trackSentMessage(sentErr);
      sqliteStore.addLog({
        level: 'error',
        source: 'whatsapp',
        command: invokedLabel,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Error en ${invokedLabel}: ${errorText}`,
        latencyMs: elapsedMs,
      });
    } finally {
      await sock.sendPresenceUpdate('paused', remoteJid).catch(() => {});
      this.emitStatus();
    }
  }

  private async handlePinterestWhatsAppCommand(
    sock: WASocket,
    msg: any,
    remoteJid: string,
    matched: { cmd: BotCommandRecord; args: string; invokedTrigger: string },
    senderName: string,
    senderRaw: string
  ): Promise<void> {
    const settings = sqliteStore.getSettings();
    const prefix = settings.prefix;
    const rawArg = matched.args.trim();
    const invokedLabel = `${prefix}${matched.invokedTrigger}`;

    if (!rawArg) {
      const usage = this.renderCommandResponse(matched.cmd, {
        senderName,
        args: '',
        latencyMs: this.lastLatencyMs ?? 1,
      });
      const sent = await sock.sendMessage(remoteJid, { text: usage }, { quoted: msg });
      this.trackSentMessage(sent);
      return;
    }

    const start = performance.now();
    await sock
      .sendMessage(remoteJid, { react: { text: '⏳', key: msg.key } })
      .catch(() => {});

    try {
      await sock.sendPresenceUpdate('composing', remoteJid).catch(() => {});

      if (isPinterestUrl(rawArg)) {
        const media = await downloadPinterestMedia(rawArg);
        const deliveryMode = await this.sendMediaCarouselCards(sock, msg, remoteJid, {
          platform: 'Pinterest',
          postUrl: media.meta.url,
          title: media.meta.title,
          author: media.meta.author,
          items: media.items,
        });

        const elapsedMs = Math.max(1, Math.round(performance.now() - start));
        this.lastLatencyMs = elapsedMs;
        sqliteStore.incrementCommandUsage(matched.cmd.id);
        sqliteStore.addLog({
          level: 'command',
          source: 'whatsapp',
          command: invokedLabel,
          sender: `${senderName} (+${senderRaw})`,
          summary: `Pinterest media (${media.items.length}: ${media.meta.videosCount} videos, ${media.meta.photosCount} fotos) enviado como ${deliveryMode === 'carousel' ? 'carrusel horizontal' : 'nativo'} (${media.engine})`,
          latencyMs: elapsedMs,
        });
        await sock
          .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
          .catch(() => {});
        return;
      }

      // Free-text Pinterest search -> horizontal carousel of up to 5 pins
      const search = await downloadPinterestSearchResults(rawArg, 5);
      const deliveryMode = await this.sendMediaCarouselCards(sock, msg, remoteJid, {
        platform: 'Pinterest',
        postUrl: search.searchUrl,
        title: `Búsqueda: ${search.query}`,
        author: 'Pinterest',
        items: search.items,
      });

      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      this.lastLatencyMs = elapsedMs;
      sqliteStore.incrementCommandUsage(matched.cmd.id);
      sqliteStore.addLog({
        level: 'command',
        source: 'whatsapp',
        command: invokedLabel,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Pinterest búsqueda "${search.query}": ${search.items.length} resultados enviados como ${deliveryMode === 'carousel' ? 'carrusel horizontal' : 'nativo'}`,
        latencyMs: elapsedMs,
      });
      await sock
        .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
        .catch(() => {});
    } catch (err: any) {
      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const errorText = err?.message || 'No se pudo procesar la solicitud de Pinterest.';
      await sock
        .sendMessage(remoteJid, { react: { text: '❌', key: msg.key } })
        .catch(() => {});
      const sentErr = await sock.sendMessage(
        remoteJid,
        { text: this.formatBotError(invokedLabel, errorText) },
        { quoted: msg }
      );
      this.trackSentMessage(sentErr);
      sqliteStore.addLog({
        level: 'error',
        source: 'whatsapp',
        command: invokedLabel,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Error en ${invokedLabel}: ${errorText}`,
        latencyMs: elapsedMs,
      });
    } finally {
      await sock.sendPresenceUpdate('paused', remoteJid).catch(() => {});
      this.emitStatus();
    }
  }

  private async handleXWhatsAppCommand(
    sock: WASocket,
    msg: any,
    remoteJid: string,
    matched: { cmd: BotCommandRecord; args: string; invokedTrigger: string },
    senderName: string,
    senderRaw: string
  ): Promise<void> {
    const settings = sqliteStore.getSettings();
    const prefix = settings.prefix;
    const actionKey = matched.cmd.trigger.toLowerCase();
    const inputUrl = matched.args.trim();

    if (!inputUrl) {
      const usage = this.renderCommandResponse(matched.cmd, {
        senderName,
        args: '',
        latencyMs: this.lastLatencyMs ?? 1,
      });
      const sent = await sock.sendMessage(remoteJid, { text: usage }, { quoted: msg });
      this.trackSentMessage(sent);
      return;
    }

    const start = performance.now();
    await sock
      .sendMessage(remoteJid, { react: { text: '⏳', key: msg.key } })
      .catch(() => {});

    try {
      if (actionKey === 'x') {
        await sock.sendPresenceUpdate('composing', remoteJid).catch(() => {});
        const media: DownloadedXPost = await downloadXMedia(inputUrl);
        const deliveryMode = await this.sendMediaCarouselCards(sock, msg, remoteJid, {
          platform: 'X',
          postUrl: media.meta.url,
          title: media.meta.title,
          author: media.meta.author,
          items: media.items,
        });

        const elapsedMs = Math.max(1, Math.round(performance.now() - start));
        this.lastLatencyMs = elapsedMs;
        sqliteStore.incrementCommandUsage(matched.cmd.id);
        sqliteStore.addLog({
          level: 'command',
          source: 'whatsapp',
          command: `${prefix}${matched.invokedTrigger}`,
          sender: `${senderName} (+${senderRaw})`,
          summary: `X media (${media.items.length}: ${media.meta.videosCount} videos, ${media.meta.photosCount} fotos) enviado como ${deliveryMode === 'carousel' ? 'carrusel horizontal' : 'nativo'} (${media.engine})`,
          latencyMs: elapsedMs,
        });
        await sock
          .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
          .catch(() => {});
        return;
      }

      // Audio voice note: 'xa'
      await sock.sendPresenceUpdate('recording', remoteJid).catch(() => {});
      const voice = await downloadXVoiceNote(inputUrl);

      const audioPayload = {
        audio: voice.buffer,
        ptt: true,
        mimetype: 'audio/ogg; codecs=opus',
        seconds: voice.seconds,
        ...(voice.waveform ? { waveform: voice.waveform } : {}),
      } as unknown as Baileys.AnyMessageContent;

      const sent = await sock.sendMessage(remoteJid, audioPayload, { quoted: msg });
      this.trackSentMessage(sent);

      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const sizeKb = Math.round(voice.buffer.length / 1024);
      this.lastLatencyMs = elapsedMs;
      sqliteStore.incrementCommandUsage(matched.cmd.id);
      sqliteStore.addLog({
        level: 'command',
        source: 'whatsapp',
        command: `${prefix}${matched.invokedTrigger}`,
        sender: `${senderName} (+${senderRaw})`,
        summary: `X nota de voz enviada: "${voice.meta.title}" (${voice.seconds}s, ${sizeKb} KB, ${voice.engine})`,
        latencyMs: elapsedMs,
      });
      await sock
        .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
        .catch(() => {});
    } catch (err: any) {
      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const errorText = err?.message || 'No se pudo procesar el enlace de X (Twitter).';
      await sock
        .sendMessage(remoteJid, { react: { text: '❌', key: msg.key } })
        .catch(() => {});
      const sentErr = await sock.sendMessage(
        remoteJid,
        { text: this.formatBotError(`${prefix}${matched.invokedTrigger}`, errorText) },
        { quoted: msg }
      );
      this.trackSentMessage(sentErr);

      sqliteStore.addLog({
        level: 'error',
        source: 'whatsapp',
        command: `${prefix}${matched.invokedTrigger}`,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Error en ${prefix}${matched.invokedTrigger}: ${errorText}`,
        latencyMs: elapsedMs,
      });
    } finally {
      await sock.sendPresenceUpdate('paused', remoteJid).catch(() => {});
      this.emitStatus();
    }
  }

  private async handleTikTokWhatsAppCommand(
    sock: WASocket,
    msg: any,
    remoteJid: string,
    matched: { cmd: BotCommandRecord; args: string; invokedTrigger: string },
    senderName: string,
    senderRaw: string
  ): Promise<void> {
    const settings = sqliteStore.getSettings();
    const prefix = settings.prefix;
    const actionKey = matched.cmd.trigger.toLowerCase();
    const inputUrl = matched.args.trim();

    if (!inputUrl) {
      const usage = this.renderCommandResponse(matched.cmd, {
        senderName,
        args: '',
        latencyMs: this.lastLatencyMs ?? 1,
      });
      const sent = await sock.sendMessage(remoteJid, { text: usage }, { quoted: msg });
      this.trackSentMessage(sent);
      return;
    }

    const start = performance.now();
    await sock
      .sendMessage(remoteJid, { react: { text: '⏳', key: msg.key } })
      .catch(() => {});

    try {
      if (actionKey === 'tt') {
        await sock.sendPresenceUpdate('composing', remoteJid).catch(() => {});
        const media = await downloadTikTokMedia(inputUrl);

        if (media.kind === 'photos') {
          const deliveryMode = await this.sendTikTokCarouselCards(sock, msg, remoteJid, media);
          const elapsedMs = Math.max(1, Math.round(performance.now() - start));
          this.lastLatencyMs = elapsedMs;
          sqliteStore.incrementCommandUsage(matched.cmd.id);
          sqliteStore.addLog({
            level: 'command',
            source: 'whatsapp',
            command: `${prefix}${matched.invokedTrigger}`,
            sender: `${senderName} (+${senderRaw})`,
            summary: `TikTok slides (${media.images.length}: ${media.liveCount} videos animados, ${media.images.length - media.liveCount} fotos) enviados como ${deliveryMode === 'carousel' ? 'carrusel horizontal' : 'archivos'} (${media.engine})`,
            latencyMs: elapsedMs,
          });
          await sock
            .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
            .catch(() => {});
          return;
        }

        try {
          const byteSize = media.sizeBytes ?? media.buffer.length;
          const sizeMb = (byteSize / (1024 * 1024)).toFixed(2);
          const caption = media.asDocument
            ? `📦 *${media.meta.title}*\n` +
              `│ Autor: ${media.meta.author} · _TikTok_\n` +
              `│ Info: \`${sizeMb} MB\`\n` +
              `↳ _Enviado como MP4 descargable (supera ${MAX_INLINE_MEDIA_MB} MB para reproducción directa; ábrelo en tu reproductor)._`
            : `🎬 *${media.meta.title}*\n` +
              `│ Autor: ${media.meta.author} · _TikTok_\n` +
              `│ Info: \`${sizeMb} MB\``;

          const videoPayload = (
            media.asDocument && media.filePath
              ? {
                  document: { url: media.filePath },
                  mimetype: 'video/mp4',
                  fileName: media.fileName || 'tiktok-video.mp4',
                  caption,
                  ...(media.jpegThumbnail
                    ? { jpegThumbnail: media.jpegThumbnail.toString('base64') }
                    : {}),
                }
              : {
                  video: media.buffer,
                  mimetype: 'video/mp4',
                  caption,
                  gifPlayback: false,
                  width: media.width,
                  height: media.height,
                  seconds: media.seconds,
                  ...(media.jpegThumbnail
                    ? { jpegThumbnail: media.jpegThumbnail.toString('base64') }
                    : {}),
                }
          ) as unknown as Baileys.AnyMessageContent;

          const endUpload = beginMediaUpload();
          let sent: any;
          try {
            sent = await sock.sendMessage(remoteJid, videoPayload, { quoted: msg });
            this.trackSentMessage(sent);
          } finally {
            try {
              media.cleanup?.();
            } catch (cleanupErr) {
              console.warn('[Storage] error limpiando video de TikTok:', cleanupErr);
            }
            endUpload();
          }

          const elapsedMs = Math.max(1, Math.round(performance.now() - start));
          this.lastLatencyMs = elapsedMs;
          sqliteStore.incrementCommandUsage(matched.cmd.id);
          sqliteStore.addLog({
            level: 'command',
            source: 'whatsapp',
            command: `${prefix}${matched.invokedTrigger}`,
            sender: `${senderName} (+${senderRaw})`,
            summary: `TikTok ${media.asDocument ? 'MP4 documento' : 'video nativo'} enviado: "${media.meta.title}" (${sizeMb} MB, ${media.engine})`,
            latencyMs: elapsedMs,
          });
          await sock
            .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
            .catch(() => {});
          return;
        } finally {
          try {
            media.cleanup?.();
          } catch {
            // Already logged above
          }
        }
      }

      // Audio voice note: 'tta'
      await sock.sendPresenceUpdate('recording', remoteJid).catch(() => {});
      const voice = await downloadTikTokVoiceNote(inputUrl);

      const audioPayload = {
        audio: voice.buffer,
        ptt: true,
        mimetype: 'audio/ogg; codecs=opus',
        seconds: voice.seconds,
        ...(voice.waveform ? { waveform: voice.waveform } : {}),
      } as unknown as Baileys.AnyMessageContent;

      const sent = await sock.sendMessage(remoteJid, audioPayload, { quoted: msg });
      this.trackSentMessage(sent);

      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const sizeKb = Math.round(voice.buffer.length / 1024);
      this.lastLatencyMs = elapsedMs;
      sqliteStore.incrementCommandUsage(matched.cmd.id);
      sqliteStore.addLog({
        level: 'command',
        source: 'whatsapp',
        command: `${prefix}${matched.invokedTrigger}`,
        sender: `${senderName} (+${senderRaw})`,
        summary: `TikTok nota de voz enviada: "${voice.meta.title}" (${voice.seconds}s, ${sizeKb} KB, ${voice.engine})`,
        latencyMs: elapsedMs,
      });
      await sock
        .sendMessage(remoteJid, { react: { text: '✅', key: msg.key } })
        .catch(() => {});
    } catch (err: any) {
      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const errorText = err?.message || 'No se pudo procesar el enlace de TikTok.';
      await sock
        .sendMessage(remoteJid, { react: { text: '❌', key: msg.key } })
        .catch(() => {});
      const sentErr = await sock.sendMessage(
        remoteJid,
        { text: this.formatBotError(`${prefix}${matched.invokedTrigger}`, errorText) },
        { quoted: msg }
      );
      this.trackSentMessage(sentErr);

      sqliteStore.addLog({
        level: 'error',
        source: 'whatsapp',
        command: `${prefix}${matched.invokedTrigger}`,
        sender: `${senderName} (+${senderRaw})`,
        summary: `Error en ${prefix}${matched.invokedTrigger}: ${errorText}`,
        latencyMs: elapsedMs,
      });
    } finally {
      await sock.sendPresenceUpdate('paused', remoteJid).catch(() => {});
      this.emitStatus();
    }
  }

  private async handleIncomingMessage(sock: WASocket, msg: any): Promise<void> {
    if (!msg || !msg.message || !msg.key) return;
    const remoteJid: string = msg.key.remoteJid || '';
    if (!remoteJid || remoteJid === 'status@broadcast') return;

    const msgId: string | undefined = msg.key.id;
    if (msgId && this.sentMessageIds.has(msgId)) {
      return;
    }

    const settings = sqliteStore.getSettings();
    const isFromMe = Boolean(msg.key.fromMe);
    const isGroup = remoteJid.endsWith('@g.us');
    const msgTsMs = extractMessageTimestampMs(msg);

    const body: string =
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      msg.message.imageMessage?.caption ||
      msg.message.videoMessage?.caption ||
      '';

    const trimmedBody = body.trim();
    if (!trimmedBody) return;

    const senderRaw = (msg.key.participant || remoteJid).split('@')[0].split(':')[0];
    const senderName = msg.pushName || `+${senderRaw}`;

    // Plain comma-separated track number reply for an active Spotify album scan
    if (!trimmedBody.startsWith(settings.prefix)) {
      if (!/^\d{1,3}(?:\s*,\s*\d{1,3})*$/.test(trimmedBody)) return;
      if (this.markMessageSeen(msgId)) return;

      const sessionKey = this.getSpotifySessionKey(remoteJid, senderRaw);
      const activeAlbum = this.getActiveSpotifyAlbumSession(sessionKey);
      if (!activeAlbum) return;

      if (
        !this.canProcessIncomingMessage({
          remoteJid,
          isFromMe,
          isGroup,
          isPermissionsCmd: false,
          msgTsMs,
        })
      ) {
        return;
      }

      const spCmd = sqliteStore
        .listCommands()
        .find((c) => c.enabled && c.type === 'system' && c.trigger.toLowerCase() === 'sp');
      if (!spCmd) return;

      await this.downloadAndSendSpotifyAlbumSelection(
        sock,
        msg,
        remoteJid,
        spCmd,
        `${settings.prefix}sp (selección)`,
        senderName,
        senderRaw,
        sessionKey,
        activeAlbum,
        trimmedBody
      );
      return;
    }

    // Deduplicate command candidates immediately BEFORE any async work or early return
    if (this.markMessageSeen(msgId)) return;

    const matched = this.matchCommand(body);
    if (!matched) return;

    const triggerKey = matched.cmd.trigger.toLowerCase();
    const isPermissionsCmd = matched.cmd.type === 'system' && triggerKey === 'permisos';

    // Unified permission + per-group + staleness + resume-cutoff enforcement
    if (
      !this.canProcessIncomingMessage({
        remoteJid,
        isFromMe,
        isGroup,
        isPermissionsCmd,
        msgTsMs,
      })
    ) {
      return;
    }

    if (isPermissionsCmd) {
      const start = performance.now();
      const result = this.applyPermissionCommand(
        matched.args,
        matched.invokedTrigger,
        settings.prefix,
        remoteJid
      );
      const sent = await sock.sendMessage(remoteJid, { text: result.text }, { quoted: msg });
      this.trackSentMessage(sent);
      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      sqliteStore.incrementCommandUsage(matched.cmd.id);
      sqliteStore.addLog({
        level: result.changed ? 'warn' : 'command',
        source: 'whatsapp',
        command: `${settings.prefix}${matched.invokedTrigger}`,
        sender: `${senderName} (+${senderRaw})`,
        summary: result.changed
          ? `Permisos actualizados desde WhatsApp: "${matched.args}"`
          : 'Consulta de permisos del bot',
        latencyMs: elapsedMs,
      });
      this.emitStatus();
      return;
    }

    if (
      matched.cmd.type === 'system' &&
      (triggerKey === 'yt' || triggerKey === 'ytv' || triggerKey === 'yta' || triggerKey === 'play')
    ) {
      await this.handleYouTubeWhatsAppCommand(sock, msg, remoteJid, matched, senderName, senderRaw);
      return;
    }

    if (matched.cmd.type === 'system' && (triggerKey === 'tt' || triggerKey === 'tta')) {
      await this.handleTikTokWhatsAppCommand(sock, msg, remoteJid, matched, senderName, senderRaw);
      return;
    }

    if (matched.cmd.type === 'system' && (triggerKey === 'x' || triggerKey === 'xa')) {
      await this.handleXWhatsAppCommand(sock, msg, remoteJid, matched, senderName, senderRaw);
      return;
    }

    if (matched.cmd.type === 'system' && (triggerKey === 'ig' || triggerKey === 'iga')) {
      await this.handleInstagramWhatsAppCommand(sock, msg, remoteJid, matched, senderName, senderRaw);
      return;
    }

    if (matched.cmd.type === 'system' && (triggerKey === 'fb' || triggerKey === 'fba')) {
      await this.handleFacebookWhatsAppCommand(sock, msg, remoteJid, matched, senderName, senderRaw);
      return;
    }

    if (matched.cmd.type === 'system' && triggerKey === 'sp') {
      await this.handleSpotifyWhatsAppCommand(sock, msg, remoteJid, matched, senderName, senderRaw);
      return;
    }

    if (matched.cmd.type === 'system' && triggerKey === 'pin') {
      await this.handlePinterestWhatsAppCommand(sock, msg, remoteJid, matched, senderName, senderRaw);
      return;
    }

    const start = performance.now();
    const currentLatency = this.lastLatencyMs ?? Math.max(1, Math.round(performance.now() - start));

    const replyText = this.renderCommandResponse(matched.cmd, {
      senderName,
      args: matched.args,
      latencyMs: currentLatency,
    });

    const sent = await sock.sendMessage(remoteJid, { text: replyText }, { quoted: msg });
    this.trackSentMessage(sent);

    const elapsedMs = Math.max(1, Math.round(performance.now() - start));
    this.lastLatencyMs = elapsedMs;
    sqliteStore.incrementCommandUsage(matched.cmd.id);

    sqliteStore.addLog({
      level: 'command',
      source: 'whatsapp',
      command: `${settings.prefix}${matched.invokedTrigger}`,
      sender: `${senderName} (+${senderRaw})`,
      summary: `Ejecutado "${settings.prefix}${matched.invokedTrigger}" en ${elapsedMs} ms`,
      latencyMs: elapsedMs,
    });

    this.emitStatus();
  }

  async testCommandExecution(rawInput: string): Promise<{
    matched: boolean;
    command: string | null;
    output: string;
    latencyMs: number;
  }> {
    await this.init();
    const start = performance.now();
    const settings = sqliteStore.getSettings();
    const matched = this.matchCommand(rawInput);

    if (!matched) {
      const elapsed = Math.max(1, Math.round(performance.now() - start));
      return {
        matched: false,
        command: null,
        output: `No se encontró ningún comando activo que coincida con "${rawInput.trim()}". Asegúrate de usar el prefijo configurado (${settings.prefix}).`,
        latencyMs: elapsed,
      };
    }

    const triggerKey = matched.cmd.trigger.toLowerCase();
    if (
      matched.cmd.type === 'system' &&
      (triggerKey === 'yt' || triggerKey === 'ytv' || triggerKey === 'yta' || triggerKey === 'play')
    ) {
      const query = matched.args.trim();
      if (!query) {
        const usage = this.renderCommandResponse(matched.cmd, {
          senderName: 'Administrador Panel',
          args: '',
          latencyMs: 1,
        });
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: usage,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }

      try {
        if (triggerKey === 'yt') {
          const results = await searchYouTube(query, 5);
          const output =
            results.length === 0
              ? `No se encontraron videos en YouTube para "${query}".`
              : `Resultados en vivo de YouTube para "${query}":\n\n` +
                results
                  .map(
                    (v, i) =>
                      `${i + 1}. ${v.title}\n   Duración: ${v.timestamp} · Canal: ${v.author}\n   ${v.url}`
                  )
                  .join('\n\n');
          const elapsedMs = Math.max(1, Math.round(performance.now() - start));
          sqliteStore.incrementCommandUsage(matched.cmd.id);
          sqliteStore.addLog({
            level: 'command',
            source: 'panel',
            command: `${settings.prefix}${matched.invokedTrigger}`,
            sender: 'Simulador Panel',
            summary: `Prueba búsqueda YouTube "${query}" (${results.length} resultados)`,
            latencyMs: elapsedMs,
          });
          return {
            matched: true,
            command: `${settings.prefix}${matched.invokedTrigger}`,
            output,
            latencyMs: elapsedMs,
          };
        }

        const [target, caps] = await Promise.all([
          resolveYouTubeTarget(query),
          getMediaCapabilities(),
        ]);
        const modeLabel =
          triggerKey === 'ytv'
            ? 'Video nativo WhatsApp (MP4 H.264/AAC, sin documento)'
            : 'Nota de Voz WhatsApp PTT (OGG Opus + waveform, sin archivo MP3)';
        const engines = [
          caps.ffmpeg ? 'ffmpeg OK' : 'ffmpeg faltante',
          caps.ytDlp ? 'yt-dlp OK' : 'Innertube JS',
        ].join(' · ');

        const output =
          `Contenido resuelto para envío en WhatsApp:\n` +
          `• Título: ${target.title}\n` +
          `• Canal: ${target.author}\n` +
          `• Duración: ${target.timestamp}\n` +
          `• Enlace: ${target.url}\n` +
          `• Formato WhatsApp: ${modeLabel}\n` +
          `• Motor servidor: ${engines}`;

        const elapsedMs = Math.max(1, Math.round(performance.now() - start));
        sqliteStore.incrementCommandUsage(matched.cmd.id);
        sqliteStore.addLog({
          level: 'command',
          source: 'panel',
          command: `${settings.prefix}${matched.invokedTrigger}`,
          sender: 'Simulador Panel',
          summary: `Prueba resolución YouTube "${target.title}"`,
          latencyMs: elapsedMs,
        });
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output,
          latencyMs: elapsedMs,
        };
      } catch (err: any) {
        const elapsedMs = Math.max(1, Math.round(performance.now() - start));
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: `Error validando solicitud YouTube: ${err?.message || 'desconocido'}`,
          latencyMs: elapsedMs,
        };
      }
    }

    if (matched.cmd.type === 'system' && triggerKey === 'permisos') {
      const output = this.formatPermissionsSummary(settings.prefix);
      return {
        matched: true,
        command: `${settings.prefix}${matched.invokedTrigger}`,
        output,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
      };
    }

    if (matched.cmd.type === 'system' && (triggerKey === 'tt' || triggerKey === 'tta')) {
      const query = matched.args.trim();
      if (!query) {
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: this.renderCommandResponse(matched.cmd, {
            senderName: 'Administrador Panel',
            args: '',
            latencyMs: 1,
          }),
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
      try {
        const [meta, caps] = await Promise.all([resolveTikTokMeta(query), getMediaCapabilities()]);
        const isPhotoPost = meta.postType === 'photos' && (meta.imagesCount || 0) > 0;
        const liveCount = meta.liveCount || 0;
        const staticCount = (meta.imagesCount || 0) - liveCount;
        const slidesDesc =
          liveCount > 0 && staticCount > 0
            ? `${liveCount} videos animados y ${staticCount} fotos`
            : liveCount > 0
            ? `${liveCount} videos animados`
            : `${meta.imagesCount} fotos`;
        const modeLabel =
          triggerKey === 'tta'
            ? 'Nota de Voz WhatsApp PTT (OGG Opus + waveform)'
            : isPhotoPost
            ? `Carrusel horizontal WhatsApp (${slidesDesc})`
            : 'Video nativo sin marca de agua (MP4 H.264/AAC)';
        const output =
          `TikTok resuelto correctamente:\n` +
          `• Título: ${meta.title}\n` +
          `• Autor: ${meta.author}\n` +
          `• Tipo: ${isPhotoPost ? `Slides (${slidesDesc})` : `Video (${meta.durationSeconds}s)`}\n` +
          `• Formato WhatsApp: ${modeLabel}\n` +
          `• Motor servidor: ${caps.ffmpeg ? 'ffmpeg OK' : 'ffmpeg faltante'} · directo/tikwm${caps.ytDlp ? '/yt-dlp' : ''}`;
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      } catch (err: any) {
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: `Error validando enlace de TikTok: ${err?.message || 'desconocido'}`,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
    }

    if (matched.cmd.type === 'system' && (triggerKey === 'x' || triggerKey === 'xa')) {
      const query = matched.args.trim();
      if (!query) {
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: this.renderCommandResponse(matched.cmd, {
            senderName: 'Administrador Panel',
            args: '',
            latencyMs: 1,
          }),
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
      try {
        const [meta, caps] = await Promise.all([resolveXMeta(query), getMediaCapabilities()]);
        const desc =
          meta.videosCount > 0 && meta.photosCount > 0
            ? `${meta.videosCount} videos y ${meta.photosCount} fotos`
            : meta.videosCount > 0
            ? `${meta.videosCount} video${meta.videosCount > 1 ? 's' : ''}`
            : `${meta.photosCount} foto${meta.photosCount > 1 ? 's' : ''}`;
        const modeLabel =
          triggerKey === 'xa'
            ? 'Nota de Voz WhatsApp PTT (OGG Opus + waveform)'
            : meta.itemsCount > 1
            ? `Carrusel horizontal WhatsApp (${desc})`
            : meta.videosCount === 1
            ? 'Video nativo MP4 H.264/AAC'
            : 'Foto nativa HD';
        const output =
          `X (Twitter) resuelto correctamente:\n` +
          `• Título: ${meta.title}\n` +
          `• Autor: ${meta.author}\n` +
          `• Contenido: ${desc}${meta.durationSeconds > 0 ? ` (${meta.durationSeconds}s)` : ''}\n` +
          `• Formato WhatsApp: ${modeLabel}\n` +
          `• Motor servidor: ${caps.ffmpeg ? 'ffmpeg OK' : 'ffmpeg faltante'} · fxtwitter/vxtwitter${caps.ytDlp ? '/yt-dlp' : ''}`;
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      } catch (err: any) {
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: `Error validando enlace de X (Twitter): ${err?.message || 'desconocido'}`,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
    }

    if (matched.cmd.type === 'system' && (triggerKey === 'ig' || triggerKey === 'iga')) {
      const query = matched.args.trim();
      if (!query) {
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: this.renderCommandResponse(matched.cmd, {
            senderName: 'Administrador Panel',
            args: '',
            latencyMs: 1,
          }),
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
      try {
        const [meta, caps] = await Promise.all([resolveInstagramMeta(query), getMediaCapabilities()]);
        const desc =
          meta.videosCount > 0 && meta.photosCount > 0
            ? `${meta.videosCount} videos y ${meta.photosCount} fotos`
            : meta.videosCount > 0
            ? `${meta.videosCount} video${meta.videosCount > 1 ? 's' : ''}`
            : `${meta.photosCount} foto${meta.photosCount > 1 ? 's' : ''}`;
        const modeLabel =
          triggerKey === 'iga'
            ? 'Nota de Voz WhatsApp PTT (OGG Opus + waveform)'
            : meta.itemsCount > 1
            ? `Carrusel horizontal WhatsApp (${desc})`
            : meta.videosCount === 1
            ? 'Video nativo MP4 H.264/AAC'
            : 'Foto nativa HD';
        const output =
          `Instagram resuelto correctamente:\n` +
          `• Título: ${meta.title}\n` +
          `• Autor: ${meta.author}\n` +
          `• Contenido: ${desc}${meta.durationSeconds > 0 ? ` (${meta.durationSeconds}s)` : ''}\n` +
          `• Formato WhatsApp: ${modeLabel}\n` +
          `• Motor servidor: ${caps.ffmpeg ? 'ffmpeg OK' : 'ffmpeg faltante'} · ig-api/embed${caps.ytDlp ? '/yt-dlp' : ''}`;
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      } catch (err: any) {
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: `Error validando enlace de Instagram: ${err?.message || 'desconocido'}`,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
    }

    if (matched.cmd.type === 'system' && (triggerKey === 'fb' || triggerKey === 'fba')) {
      const query = matched.args.trim();
      if (!query) {
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: this.renderCommandResponse(matched.cmd, {
            senderName: 'Administrador Panel',
            args: '',
            latencyMs: 1,
          }),
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
      try {
        const [meta, caps] = await Promise.all([resolveFacebookMeta(query), getMediaCapabilities()]);
        const desc =
          meta.videosCount > 0 && meta.photosCount > 0
            ? `${meta.videosCount} videos y ${meta.photosCount} fotos`
            : meta.videosCount > 0
            ? `${meta.videosCount} video${meta.videosCount > 1 ? 's' : ''}`
            : `${meta.photosCount} foto${meta.photosCount > 1 ? 's' : ''}`;
        const modeLabel =
          triggerKey === 'fba'
            ? 'Nota de Voz WhatsApp PTT (OGG Opus + waveform)'
            : meta.itemsCount > 1
            ? `Carrusel horizontal WhatsApp (${desc})`
            : meta.videosCount === 1
            ? 'Video nativo MP4 H.264/AAC'
            : 'Foto nativa HD';
        const output =
          `Facebook resuelto correctamente:\n` +
          `• Título: ${meta.title}\n` +
          `• Autor: ${meta.author}\n` +
          `• Contenido: ${desc}${meta.durationSeconds > 0 ? ` (${meta.durationSeconds}s)` : ''}${meta.hasBackgroundAudio ? ' · Audio de fondo detectado' : ''}\n` +
          `• Formato WhatsApp: ${modeLabel}\n` +
          `• Motor servidor: ${caps.ffmpeg ? 'ffmpeg OK' : 'ffmpeg faltante'} · fb-ssr${caps.ytDlp ? '/yt-dlp' : ''}`;
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      } catch (err: any) {
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: `Error validando enlace de Facebook: ${err?.message || 'desconocido'}`,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
    }

    if (matched.cmd.type === 'system' && triggerKey === 'sp') {
      const query = matched.args.trim();
      const lower = query.toLowerCase();
      if (lower === 'estado' || lower === 'cookies' || lower === 'status') {
        const cs = getSpotifyCookieStatus();
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: `Spotify cookies: ${cs.configured ? `detectadas (${cs.source}, sp_dc=${cs.hasSpDc ? 'sí' : 'no'})` : 'no configuradas'}\n${cs.note}`,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
      if (!query || lower === 'lista' || lower === 'list' || lower === 'cancelar' || lower === 'cancel' || /^\d{1,3}(?:\s*,\s*\d{1,3})*$/.test(query)) {
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output:
            lower === 'cancelar' || lower === 'cancel' || lower === 'lista' || lower === 'list' || /^\d/.test(query)
              ? 'La selección interactiva solo funciona en un chat real de WhatsApp tras escanear un enlace o realizar una búsqueda.'
              : this.renderCommandResponse(matched.cmd, {
                  senderName: 'Administrador Panel',
                  args: '',
                  latencyMs: 1,
                }),
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
      try {
        if (/^album\s+/i.test(query) && !isSpotifyUrl(query)) {
          const found = await searchAndResolveSpotifyAlbum(query.replace(/^album\s+/i, '').trim());
          return {
            matched: true,
            command: `${settings.prefix}${matched.invokedTrigger}`,
            output: formatSpotifyAlbumList(found.album, settings.prefix),
            latencyMs: Math.max(1, Math.round(performance.now() - start)),
          };
        }
        if (!isSpotifyUrl(query)) {
          const found = await searchSpotifyTracks(query, 8);
          return {
            matched: true,
            command: `${settings.prefix}${matched.invokedTrigger}`,
            output: formatSpotifySearchList(found.query, found.tracks, settings.prefix, found.source),
            latencyMs: Math.max(1, Math.round(performance.now() - start)),
          };
        }
        const meta = await resolveSpotifyMeta(query);
        if (meta.kind === 'album') {
          return {
            matched: true,
            command: `${settings.prefix}${matched.invokedTrigger}`,
            output: formatSpotifyAlbumList(meta, settings.prefix),
            latencyMs: Math.max(1, Math.round(performance.now() - start)),
          };
        }
        const matchedYt = await findYouTubeMatchForSpotifyTrack(meta.track).catch(() => null);
        const cs = getSpotifyCookieStatus();
        const output =
          `Spotify resuelto correctamente:\n` +
          `• Canción: ${meta.track.title}\n` +
          `• Artista: ${meta.track.artists}\n` +
          `• Duración: ${formatSpotifyDuration(meta.track.durationSeconds)}\n` +
          `• Cookies Spotify: ${cs.configured ? `${cs.source} (sp_dc=${cs.hasSpDc ? 'sí' : 'no'})` : 'no configuradas (respaldo público)'}\n` +
          `• Audio coincidente: ${matchedYt ? `${matchedYt.title} — ${matchedYt.author} (${formatSpotifyDuration(matchedYt.durationSeconds)})` : 'Se resolverá al descargar'}\n` +
          `• Formato WhatsApp: Nota de Voz PTT (OGG Opus + waveform)`;
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      } catch (err: any) {
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: `Error validando solicitud de Spotify: ${err?.message || 'desconocido'}`,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
    }

    if (matched.cmd.type === 'system' && triggerKey === 'pin') {
      const query = matched.args.trim();
      if (!query) {
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: this.renderCommandResponse(matched.cmd, {
            senderName: 'Administrador Panel',
            args: '',
            latencyMs: 1,
          }),
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
      try {
        if (isPinterestUrl(query)) {
          const [meta, caps] = await Promise.all([resolvePinterestMeta(query), getMediaCapabilities()]);
          const desc =
            meta.videosCount > 0 && meta.photosCount > 0
              ? `${meta.videosCount} videos y ${meta.photosCount} fotos`
              : meta.videosCount > 0
              ? `${meta.videosCount} video${meta.videosCount > 1 ? 's' : ''}`
              : `${meta.photosCount} foto${meta.photosCount > 1 ? 's' : ''}`;
          const output =
            `Pinterest resuelto correctamente:\n` +
            `• Título: ${meta.title}\n` +
            `• Autor: ${meta.author}\n` +
            `• Contenido: ${desc}\n` +
            `• Formato WhatsApp: ${meta.itemsCount > 1 ? `Carrusel horizontal (${desc})` : meta.videosCount === 1 ? 'Video nativo MP4 H.264/AAC' : 'Foto nativa HD'}\n` +
            `• Motor: ${meta.engine} · ${caps.ffmpeg ? 'ffmpeg OK' : 'ffmpeg faltante'}`;
          return {
            matched: true,
            command: `${settings.prefix}${matched.invokedTrigger}`,
            output,
            latencyMs: Math.max(1, Math.round(performance.now() - start)),
          };
        }
        const results = await searchPinterest(query, 5);
        const lines = results.map((r, i) => `${i + 1}. ${r.title} (${r.author})${r.isVideo ? ' [video]' : ''}`);
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: `Resultados de Pinterest para "${query}":\n${lines.join('\n')}\n• Formato WhatsApp: Carrusel horizontal de ${results.length} imágenes`,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      } catch (err: any) {
        return {
          matched: true,
          command: `${settings.prefix}${matched.invokedTrigger}`,
          output: `Error validando solicitud de Pinterest: ${err?.message || 'desconocido'}`,
          latencyMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
    }

    const liveLatency = this.lastLatencyMs ?? Math.max(1, Math.round(performance.now() - start));
    const output = this.renderCommandResponse(matched.cmd, {
      senderName: 'Administrador Panel',
      args: matched.args,
      latencyMs: liveLatency,
    });

    const elapsedMs = Math.max(1, Math.round(performance.now() - start));
    sqliteStore.incrementCommandUsage(matched.cmd.id);
    sqliteStore.addLog({
      level: 'command',
      source: 'panel',
      command: `${settings.prefix}${matched.invokedTrigger}`,
      sender: 'Simulador Panel',
      summary: `Prueba ejecutada para "${settings.prefix}${matched.invokedTrigger}"`,
      latencyMs: elapsedMs,
    });

    return {
      matched: true,
      command: `${settings.prefix}${matched.invokedTrigger}`,
      output,
      latencyMs: elapsedMs,
    };
  }
}

export const botManager = new BotManager();
