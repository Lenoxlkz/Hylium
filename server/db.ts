import fs from 'fs';
import path from 'path';
import initSqlJs, { Database as SqlJsDatabase } from 'sql.js';

export type BotCommandCategory =
  | 'perfil'
  | 'bot'
  | 'descargas'
  | 'utilidades'
  | 'moderacion'
  | 'general';

const VALID_CATEGORIES = new Set<BotCommandCategory>([
  'perfil',
  'bot',
  'descargas',
  'utilidades',
  'moderacion',
  'general',
]);

function normalizeCategory(input?: string | null): BotCommandCategory {
  const clean = String(input || '').trim().toLowerCase() as BotCommandCategory;
  return VALID_CATEGORIES.has(clean) ? clean : 'general';
}

export interface BotCommandRecord {
  id: string;
  trigger: string;
  type: 'system' | 'custom';
  category: BotCommandCategory;
  description: string;
  response: string;
  matchMode: 'exact' | 'prefix';
  enabled: boolean;
  usageCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface BotLogRecord {
  id: number;
  level: 'info' | 'command' | 'warn' | 'error';
  source: 'whatsapp' | 'panel' | 'system';
  command: string | null;
  sender: string | null;
  summary: string;
  latencyMs: number | null;
  createdAt: number;
}

export type GroupFilterMode = 'all_except_blocked' | 'only_allowed';

export interface PermissionCutoffs {
  replySelf: number;
  replyOthers: number;
  replyInGroups: number;
  replyInPrivate: number;
  groupsGlobal: number;
  groups: Record<string, number>;
}

export interface BotSettings {
  botName: string;
  prefix: '!' | '/';
  replySelf: boolean;
  replyOthers: boolean;
  replyInGroups: boolean;
  replyInPrivate: boolean;
  groupFilterMode: GroupFilterMode;
  allowedGroups: string[];
  blockedGroups: string[];
  autoReconnect: boolean;
  maxLogs: number;
  publicTunnelUrl: string;
}

const GROUP_JID_RE = /^\d[\d-]{3,}@g\.us$/;

export function normalizeGroupJid(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!GROUP_JID_RE.test(trimmed)) return null;
  return trimmed;
}

export function sanitizeGroupIdList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  for (const item of input) {
    const valid = normalizeGroupJid(item);
    if (valid) {
      seen.add(valid);
      if (seen.size >= 500) break;
    }
  }
  return Array.from(seen);
}

function parseGroupIdListJson(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    return sanitizeGroupIdList(JSON.parse(raw));
  } catch {
    return [];
  }
}

function computeGroupAllowed(
  groupJid: string,
  mode: GroupFilterMode,
  allowedGroups: string[],
  blockedGroups: string[]
): boolean {
  if (mode === 'only_allowed') {
    return allowedGroups.includes(groupJid);
  }
  return !blockedGroups.includes(groupJid);
}

class LocalSqliteStore {
  private db: SqlJsDatabase | null = null;
  private dbPath: string;
  private initPromise: Promise<void> | null = null;
  private flushTimer: NodeJS.Timeout | null = null;
  private isDirty = false;
  private lastWriteError: string | null = null;
  private flushBackoffMs = 0;
  private nextAllowedFlushAt = 0;
  private lastFlushLogAt = 0;
  private consecutiveFlushFailures = 0;
  private logListeners = new Set<(log: BotLogRecord) => void>();

  constructor() {
    const configured = process.env.SQLITE_DB_PATH?.trim();
    this.dbPath = configured
      ? path.resolve(process.cwd(), configured)
      : path.resolve(process.cwd(), 'data', 'bot.sqlite');
  }

  getDbPath(): string {
    return this.dbPath;
  }

  getLastWriteError(): string | null {
    return this.lastWriteError;
  }

  async init(): Promise<void> {
    if (this.db) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const dir = path.dirname(this.dbPath);
      fs.mkdirSync(dir, { recursive: true });

      const SQL = await initSqlJs({
        locateFile: (file: string) =>
          path.resolve(process.cwd(), 'node_modules/sql.js/dist', file),
      });

      if (fs.existsSync(this.dbPath)) {
        const buffer = fs.readFileSync(this.dbPath);
        this.db = new SQL.Database(buffer);
      } else {
        this.db = new SQL.Database();
      }

      this.runMigrations();
      this.seedDefaults();
      this.flushNow(true);
    })();

    return this.initPromise;
  }

  private ensureDb(): SqlJsDatabase {
    if (!this.db) {
      throw new Error('SQLite store not initialized yet.');
    }
    return this.db;
  }

  private runMigrations(): void {
    const db = this.ensureDb();
    db.run(`
      CREATE TABLE IF NOT EXISTS auth_creds (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS auth_keys (
        category TEXT NOT NULL,
        key_id TEXT NOT NULL,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (category, key_id)
      );

      CREATE TABLE IF NOT EXISTS commands (
        id TEXT PRIMARY KEY,
        trigger TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL DEFAULT 'custom',
        category TEXT NOT NULL DEFAULT 'general',
        description TEXT NOT NULL DEFAULT '',
        response TEXT NOT NULL,
        match_mode TEXT NOT NULL DEFAULT 'exact',
        enabled INTEGER NOT NULL DEFAULT 1,
        usage_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        level TEXT NOT NULL,
        source TEXT NOT NULL,
        command TEXT,
        sender TEXT,
        summary TEXT NOT NULL,
        latency_ms INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // Migrate existing SQLite databases that predate the category column
    const colsStmt = db.prepare('PRAGMA table_info(commands)');
    let hasCategoryCol = false;
    while (colsStmt.step()) {
      const col = colsStmt.getAsObject() as { name?: string };
      if (col.name === 'category') {
        hasCategoryCol = true;
        break;
      }
    }
    colsStmt.free();

    if (!hasCategoryCol) {
      db.run("ALTER TABLE commands ADD COLUMN category TEXT NOT NULL DEFAULT 'general';");
      db.run("UPDATE commands SET category = 'bot' WHERE id IN ('sys-ping', 'sys-status', 'sys-uptime', 'sys-ayuda');");
      db.run("UPDATE commands SET category = 'perfil' WHERE id IN ('sys-perfil', 'custom-hola');");
    }
  }

  private seedDefaults(): void {
    const db = this.ensureDb();
    const now = Date.now();

    const defaultSettings: Record<string, string> = {
      botName: 'Hylium Bot',
      prefix: process.env.BOT_DEFAULT_PREFIX === '/' ? '/' : '!',
      replySelf: 'true',
      replyOthers: 'true',
      replyInGroups: 'true',
      replyInPrivate: 'true',
      groupFilterMode: 'all_except_blocked',
      allowedGroups: '[]',
      blockedGroups: '[]',
      permissionCutoffs: JSON.stringify({
        replySelf: 0,
        replyOthers: 0,
        replyInGroups: 0,
        replyInPrivate: 0,
        groupsGlobal: 0,
        groups: {},
      }),
      autoReconnect: 'true',
      maxLogs: '300',
      publicTunnelUrl: '',
    };

    for (const [key, value] of Object.entries(defaultSettings)) {
      const stmt = db.prepare('SELECT value FROM settings WHERE key = ?');
      stmt.bind([key]);
      const exists = stmt.step();
      stmt.free();
      if (!exists) {
        const ins = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
        ins.run([key, value, now]);
        ins.free();
      }
    }

    // Migrate legacy default brand name without overwriting custom user names
    db.run(
      "UPDATE settings SET value = 'Hylium Bot', updated_at = ? WHERE key = 'botName' AND value = 'WhatsApp Bot Bridge'",
      [now]
    );

    const systemCommands: Array<{
      id: string;
      trigger: string;
      category: BotCommandCategory;
      matchMode?: 'exact' | 'prefix';
      description: string;
      response: string;
    }> = [
      {
        id: 'sys-ping',
        trigger: 'ping',
        category: 'bot',
        description: 'Mide la latencia en tiempo real del servidor y WhatsApp.',
        response:
          '✦ *Pong* · Respuesta activa\n' +
          '│ Latencia: `{latencia} ms`\n' +
          '│ Hora: `{hora}`',
      },
      {
        id: 'sys-status',
        trigger: 'status',
        category: 'bot',
        description: 'Estado del servidor, uso de RAM, SQLite y tiempo activo.',
        response:
          '✦ *Estado de {bot}*\n' +
          '│ ✅ En línea y operativo\n' +
          '│ Latencia: `{latencia} ms`\n' +
          '│ Actividad: `{uptime}`\n' +
          '│ Memoria RAM: `{ram}`\n' +
          '│ Entorno: `{entorno}`',
      },
      {
        id: 'sys-uptime',
        trigger: 'uptime',
        category: 'bot',
        description: 'Tiempo encendido sin interrupciones.',
        response:
          '✦ *Actividad continua*\n' +
          '│ Tiempo activo: `{uptime}`\n' +
          '│ Base local: SQLite operativa ✅',
      },
      {
        id: 'sys-ayuda',
        trigger: 'ayuda',
        category: 'bot',
        description: 'Lista organizada de comandos activos y sus alias.',
        response:
          '✦ *{bot}* · Menú de comandos\n' +
          '│ Prefijo activo: `{prefijo}`\n' +
          '│ _🎬 Video · 🖼️ Foto · 🎵 Audio · 📦 Carrusel_\n' +
          '──────────────\n' +
          '{lista_comandos}\n' +
          '──────────────\n' +
          '_Tip: envía un comando sin enlace para ver su uso detallado._',
      },
      {
        id: 'sys-perfil',
        trigger: 'perfil',
        category: 'perfil',
        description: 'Datos básicos del usuario y contexto actual del bot.',
        response:
          '✦ *Perfil de {nombre}*\n' +
          '│ Bot activo: *{bot}*\n' +
          '│ Prefijo: `{prefijo}`\n' +
          '│ Latencia: `{latencia} ms`\n' +
          '│ Hora servidor: `{hora}`',
      },
      {
        id: 'sys-yt',
        trigger: 'yt',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Busca videos en YouTube y devuelve enlaces.',
        response:
          '🎬 *Buscar en YouTube*\n' +
          '▸ Uso: `{prefijo}yt <búsqueda>`\n' +
          '↳ _Ejemplo:_ `{prefijo}yt musica lofi`',
      },
      {
        id: 'sys-ytv',
        trigger: 'ytv',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Video nativo MP4 de YouTube.',
        response:
          '🎬 *YouTube a Video MP4*\n' +
          '▸ Uso: `{prefijo}ytv <enlace o nombre>`\n' +
          '↳ _Alias:_ `video`, `ytmp4`, `mp4`',
      },
      {
        id: 'sys-yta',
        trigger: 'yta',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Audio de YouTube como Nota de Voz (PTT).',
        response:
          '🎵 *YouTube a Nota de Voz*\n' +
          '▸ Uso: `{prefijo}yta <enlace o canción>`\n' +
          '↳ _Alias:_ `audio`, `voz`, `ptt`, `ytmp3`',
      },
      {
        id: 'sys-play',
        trigger: 'play',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Busca y envía música directo en Nota de Voz.',
        response:
          '🎵 *Reproducir rápido (YouTube)*\n' +
          '▸ Uso: `{prefijo}play <nombre o artista>`\n' +
          '↳ _Ejemplo:_ `{prefijo}play The Neighbourhood How`',
      },
      {
        id: 'sys-tt',
        trigger: 'tt',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Video sin marca, fotos o live images en carrusel.',
        response:
          '🎬 *TikTok Multimedia*\n' +
          '▸ Uso: `{prefijo}tt <enlace de TikTok>`\n' +
          '↳ _Soporta:_ video HD, fotos y carrusel\n' +
          '↳ _Alias:_ `tiktok`, `ttv`, `ttfotos`',
      },
      {
        id: 'sys-tta',
        trigger: 'tta',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Audio de TikTok como Nota de Voz (PTT).',
        response:
          '🎵 *TikTok Audio (PTT)*\n' +
          '▸ Uso: `{prefijo}tta <enlace de TikTok>`\n' +
          '↳ _Alias:_ `ttaudio`, `tiktoka`, `ttvoz`',
      },
      {
        id: 'sys-x',
        trigger: 'x',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Fotos, videos, GIFs y carruseles de X (Twitter).',
        response:
          '📦 *X (Twitter) Multimedia*\n' +
          '▸ Uso: `{prefijo}x <enlace de X/Twitter>`\n' +
          '↳ _Alias:_ `tw`, `twitter`, `xv`, `xfotos`',
      },
      {
        id: 'sys-xa',
        trigger: 'xa',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Audio de videos de X como Nota de Voz (PTT).',
        response:
          '🎵 *X (Twitter) Audio (PTT)*\n' +
          '▸ Uso: `{prefijo}xa <enlace de X/Twitter>`\n' +
          '↳ _Alias:_ `xaudio`, `xvoz`, `twa`',
      },
      {
        id: 'sys-ig',
        trigger: 'ig',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Fotos, videos, reels y carruseles de Instagram.',
        response:
          '📦 *Instagram Multimedia*\n' +
          '▸ Uso: `{prefijo}ig <enlace de Instagram>`\n' +
          '↳ _Alias:_ `instagram`, `insta`, `reel`, `igfotos`',
      },
      {
        id: 'sys-iga',
        trigger: 'iga',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Audio de reels, videos o posts con cookies.',
        response:
          '🎵 *Instagram Audio (PTT)*\n' +
          '▸ Uso: `{prefijo}iga <enlace de Instagram>`\n' +
          '↳ _Alias:_ `igaudio`, `igvoz`, `reelaudio`',
      },
      {
        id: 'sys-fb',
        trigger: 'fb',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Fotos, videos, reels y carruseles de Facebook.',
        response:
          '📦 *Facebook Multimedia*\n' +
          '▸ Uso: `{prefijo}fb <enlace de Facebook>`\n' +
          '↳ _Alias:_ `facebook`, `fbv`, `fbfotos`, `fbreel`',
      },
      {
        id: 'sys-fba',
        trigger: 'fba',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Audio de reels, videos y posts con música.',
        response:
          '🎵 *Facebook Audio (PTT)*\n' +
          '▸ Uso: `{prefijo}fba <enlace de Facebook>`\n' +
          '↳ _Alias:_ `fbaudio`, `fbvoz`, `facebooka`',
      },
      {
        id: 'sys-sp',
        trigger: 'sp',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Canciones, álbumes y búsqueda (máx. 10 por tanda).',
        response:
          '🎵 *Spotify / Música*\n' +
          '▸ Canción: `{prefijo}sp <enlace track>`\n' +
          '▸ Álbum: `{prefijo}sp <enlace album>`\n' +
          '▸ Buscar: `{prefijo}sp <canción o artista>`\n' +
          '↳ _Álbum por nombre:_ `{prefijo}sp album <nombre>`\n' +
          '↳ _Selección:_ `1, 3, 5` · `{prefijo}sp lista` · `{prefijo}sp cancelar`\n' +
          '↳ _Cookies:_ `{prefijo}sp estado`',
      },
      {
        id: 'sys-pin',
        trigger: 'pin',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Pines (foto, video, carrusel) y búsqueda visual.',
        response:
          '🖼️ *Pinterest Multimedia y Búsqueda*\n' +
          '▸ Descargar: `{prefijo}pin <enlace pin.it o pinterest>`\n' +
          '▸ Buscar: `{prefijo}pin <texto a buscar>`\n' +
          '↳ _Alias:_ `pinterest`, `pindl`, `pinsearch`, `pinbuscar`',
      },
      {
        id: 'sys-permisos',
        trigger: 'permisos',
        category: 'moderacion',
        matchMode: 'prefix',
        description: 'Solo propietario: controla respuestas (on/off).',
        response:
          '✦ *Permisos del Bot* _(solo propietario)_\n' +
          '▸ Uso: `{prefijo}permisos <alcance> <on|off>`\n' +
          '↳ _Alcances:_ `otros`, `grupos`, `privado`, `propios`\n' +
          '↳ _Atajo:_ `{prefijo}publico on/off`',
      },
    ];

    for (const cmd of systemCommands) {
      const stmt = db.prepare('SELECT id, type FROM commands WHERE id = ? OR trigger = ?');
      stmt.bind([cmd.id, cmd.trigger]);
      const exists = stmt.step();
      const existingRow = exists ? (stmt.getAsObject() as { id?: string; type?: string }) : null;
      stmt.free();
      if (!exists) {
        const ins = db.prepare(
          `INSERT INTO commands (id, trigger, type, category, description, response, match_mode, enabled, usage_count, created_at, updated_at)
           VALUES (?, ?, 'system', ?, ?, ?, ?, 1, 0, ?, ?)`
        );
        ins.run([
          cmd.id,
          cmd.trigger,
          cmd.category,
          cmd.description,
          cmd.response,
          cmd.matchMode || 'exact',
          now,
          now,
        ]);
        ins.free();
      } else if (existingRow?.id === cmd.id && existingRow?.type === 'system') {
        // Refresh built-in system copy/templates without touching enabled state, usage count, or custom commands
        const upd = db.prepare(
          `UPDATE commands SET description = ?, response = ?, category = ?, match_mode = ? WHERE id = ?`
        );
        upd.run([cmd.description, cmd.response, cmd.category, cmd.matchMode || 'exact', cmd.id]);
        upd.free();
      }
    }

    // Add one starter custom command only if there are zero custom commands yet
    const customCountStmt = db.prepare("SELECT COUNT(*) as total FROM commands WHERE type = 'custom'");
    customCountStmt.step();
    const customCountRow = customCountStmt.getAsObject() as { total?: number };
    customCountStmt.free();

    if ((customCountRow.total || 0) === 0) {
      const ins = db.prepare(
        `INSERT INTO commands (id, trigger, type, category, description, response, match_mode, enabled, usage_count, created_at, updated_at)
         VALUES (?, ?, 'custom', 'perfil', ?, ?, 'exact', 1, 0, ?, ?)`
      );
      ins.run([
        'custom-hola',
        'hola',
        'Saludo de bienvenida personalizado para probar el bot.',
        '✦ *¡Hola, {nombre}!*\n│ Soy *{bot}*, listo para ayudarte.\n↳ Escribe `{prefijo}ayuda` para ver el menú.',
        now,
        now,
      ]);
      ins.free();
    }
  }

  scheduleFlush(): void {
    this.isDirty = true;
    if (this.flushTimer) return;
    const now = Date.now();
    const delayMs = this.nextAllowedFlushAt > now ? Math.max(150, this.nextAllowedFlushAt - now) : 150;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushNow();
    }, delayMs);
    this.flushTimer.unref?.();
  }

  private flushMutation(): void {
    this.isDirty = true;
    if (this.nextAllowedFlushAt > Date.now()) {
      this.scheduleFlush();
    } else {
      this.flushNow(true);
    }
  }

  flushNow(force = false): void {
    if (!this.db) return;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const now = Date.now();
    if (!force && !this.isDirty && fs.existsSync(this.dbPath)) {
      return;
    }
    if (!force && this.nextAllowedFlushAt > now) {
      this.scheduleFlush();
      return;
    }
    const tmpPath = `${this.dbPath}.tmp`;
    try {
      const data = this.db.export();
      const buffer = Buffer.from(data);
      fs.writeFileSync(tmpPath, buffer);
      fs.renameSync(tmpPath, this.dbPath);
      if (this.consecutiveFlushFailures > 0) {
        console.log(
          `[SQLite] Escritura recuperada tras ${this.consecutiveFlushFailures} reintento(s).`
        );
      }
      this.isDirty = false;
      this.lastWriteError = null;
      this.flushBackoffMs = 0;
      this.nextAllowedFlushAt = 0;
      this.consecutiveFlushFailures = 0;
    } catch (err: any) {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // Ignore cleanup failure
      }
      this.isDirty = true;
      this.consecutiveFlushFailures += 1;
      this.flushBackoffMs = Math.min(60_000, this.flushBackoffMs ? this.flushBackoffMs * 2 : 5_000);
      this.nextAllowedFlushAt = now + this.flushBackoffMs;
      const code = err?.code ? String(err.code) : '';
      const msg = err?.message || 'Error escribiendo archivo SQLite';
      this.lastWriteError = msg;

      if (this.consecutiveFlushFailures === 1 || now - this.lastFlushLogAt >= 30_000) {
        this.lastFlushLogAt = now;
        const hint =
          code === 'ENOSPC'
            ? ' (volumen compartido del host sin espacio libre; tu cuota puede seguir libre)'
            : '';
        console.warn(
          `[SQLite] Flush pospuesto (${code || msg})${hint} · reintento en ${Math.round(
            this.flushBackoffMs / 1000
          )}s`
        );
      }
      this.scheduleFlush();
    }
  }

  getDatabaseDiagnostics(): {
    dbPath: string;
    exists: boolean;
    sizeBytes: number;
    writable: boolean;
    lastWriteError: string | null;
    authRegistered: boolean;
    commandsCount: number;
    logsCount: number;
  } {
    const db = this.ensureDb();
    let sizeBytes = 0;
    const exists = fs.existsSync(this.dbPath);
    if (exists) {
      try {
        sizeBytes = fs.statSync(this.dbPath).size;
      } catch {
        sizeBytes = 0;
      }
    }

    let writable = false;
    try {
      fs.accessSync(path.dirname(this.dbPath), fs.constants.W_OK);
      writable = true;
    } catch {
      writable = false;
    }

    const credsStmt = db.prepare("SELECT data FROM auth_creds WHERE id = 'default'");
    let authRegistered = false;
    if (credsStmt.step()) {
      const row = credsStmt.getAsObject() as { data?: string };
      if (row.data) {
        try {
          const parsed = JSON.parse(row.data);
          authRegistered = Boolean(parsed?.registered);
        } catch {
          authRegistered = false;
        }
      }
    }
    credsStmt.free();

    const cmdStmt = db.prepare('SELECT COUNT(*) as total FROM commands');
    cmdStmt.step();
    const commandsCount = Number((cmdStmt.getAsObject() as { total?: number }).total || 0);
    cmdStmt.free();

    const logStmt = db.prepare('SELECT COUNT(*) as total FROM logs');
    logStmt.step();
    const logsCount = Number((logStmt.getAsObject() as { total?: number }).total || 0);
    logStmt.free();

    return {
      dbPath: this.dbPath,
      exists,
      sizeBytes,
      writable,
      lastWriteError: this.lastWriteError,
      authRegistered,
      commandsCount,
      logsCount,
    };
  }

  // --- Auth Credentials & Keys ---

  getAuthCredsRaw(): string | null {
    const db = this.ensureDb();
    const stmt = db.prepare("SELECT data FROM auth_creds WHERE id = 'default'");
    let result: string | null = null;
    if (stmt.step()) {
      const row = stmt.getAsObject() as { data?: string };
      result = row.data || null;
    }
    stmt.free();
    return result;
  }

  setAuthCredsRaw(serialized: string): void {
    const db = this.ensureDb();
    const stmt = db.prepare(
      `INSERT INTO auth_creds (id, data, updated_at) VALUES ('default', ?, ?)
       ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`
    );
    stmt.run([serialized, Date.now()]);
    stmt.free();
    this.flushMutation();
  }

  getAuthKeyRaw(category: string, keyId: string): string | null {
    const db = this.ensureDb();
    const stmt = db.prepare('SELECT data FROM auth_keys WHERE category = ? AND key_id = ?');
    stmt.bind([category, keyId]);
    let result: string | null = null;
    if (stmt.step()) {
      const row = stmt.getAsObject() as { data?: string };
      result = row.data || null;
    }
    stmt.free();
    return result;
  }

  setAuthKeyRaw(category: string, keyId: string, serialized: string): void {
    const db = this.ensureDb();
    const stmt = db.prepare(
      `INSERT INTO auth_keys (category, key_id, data, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(category, key_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`
    );
    stmt.run([category, keyId, serialized, Date.now()]);
    stmt.free();
    this.scheduleFlush();
  }

  deleteAuthKey(category: string, keyId: string): void {
    const db = this.ensureDb();
    const stmt = db.prepare('DELETE FROM auth_keys WHERE category = ? AND key_id = ?');
    stmt.run([category, keyId]);
    stmt.free();
    this.scheduleFlush();
  }

  clearAllAuth(): void {
    const db = this.ensureDb();
    db.run('DELETE FROM auth_creds; DELETE FROM auth_keys;');
    this.flushMutation();
  }

  // --- Commands CRUD ---

  listCommands(): BotCommandRecord[] {
    const db = this.ensureDb();
    const stmt = db.prepare(
      'SELECT id, trigger, type, category, description, response, match_mode, enabled, usage_count, created_at, updated_at FROM commands ORDER BY category ASC, type DESC, trigger ASC'
    );
    const items: BotCommandRecord[] = [];
    while (stmt.step()) {
      const r = stmt.getAsObject() as Record<string, any>;
      items.push({
        id: String(r.id),
        trigger: String(r.trigger),
        type: r.type === 'system' ? 'system' : 'custom',
        category: normalizeCategory(r.category),
        description: String(r.description || ''),
        response: String(r.response || ''),
        matchMode: r.match_mode === 'prefix' ? 'prefix' : 'exact',
        enabled: Number(r.enabled) === 1,
        usageCount: Number(r.usage_count || 0),
        createdAt: Number(r.created_at),
        updatedAt: Number(r.updated_at),
      });
    }
    stmt.free();
    return items;
  }

  getCommandByTrigger(trigger: string): BotCommandRecord | null {
    const clean = trigger.trim().toLowerCase();
    const all = this.listCommands();
    return all.find((c) => c.trigger.toLowerCase() === clean) || null;
  }

  upsertCommand(input: {
    id?: string;
    trigger: string;
    category?: BotCommandCategory | string;
    description?: string;
    response: string;
    matchMode?: 'exact' | 'prefix';
    enabled?: boolean;
  }): BotCommandRecord {
    const db = this.ensureDb();
    const now = Date.now();
    const normalizedTrigger = input.trigger.trim().replace(/^[!/]+/, '').toLowerCase();
    if (!normalizedTrigger || normalizedTrigger.length > 32 || /\s/.test(normalizedTrigger)) {
      throw new Error('El comando debe ser una sola palabra sin espacios (máximo 32 caracteres).');
    }
    if (!input.response || !input.response.trim()) {
      throw new Error('La respuesta del comando no puede estar vacía.');
    }

    const effectiveCategory = normalizeCategory(input.category);

    if (input.id) {
      const checkStmt = db.prepare('SELECT trigger, type, usage_count, created_at FROM commands WHERE id = ?');
      checkStmt.bind([input.id]);
      const exists = checkStmt.step();
      const row = exists ? (checkStmt.getAsObject() as Record<string, any>) : null;
      checkStmt.free();

      if (exists && row) {
        const isSystem = row.type === 'system';
        const effectiveTrigger = isSystem ? String(row.trigger) : normalizedTrigger;
        const upd = db.prepare(
          `UPDATE commands SET trigger = ?, category = ?, description = ?, response = ?, match_mode = ?, enabled = ?, updated_at = ? WHERE id = ?`
        );
        upd.run([
          effectiveTrigger,
          effectiveCategory,
          (input.description || '').trim(),
          input.response.trim(),
          input.matchMode === 'prefix' ? 'prefix' : 'exact',
          input.enabled === false ? 0 : 1,
          now,
          input.id,
        ]);
        upd.free();
        this.flushMutation();
        const updated = this.listCommands().find((c) => c.id === input.id);
        if (updated) return updated;
      }
    }

    const existingTrigger = this.getCommandByTrigger(normalizedTrigger);
    if (existingTrigger) {
      throw new Error(`Ya existe un comando llamado "${normalizedTrigger}".`);
    }

    const newId = input.id || `cmd-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const ins = db.prepare(
      `INSERT INTO commands (id, trigger, type, category, description, response, match_mode, enabled, usage_count, created_at, updated_at)
       VALUES (?, ?, 'custom', ?, ?, ?, ?, ?, 0, ?, ?)`
    );
    ins.run([
      newId,
      normalizedTrigger,
      effectiveCategory,
      (input.description || '').trim(),
      input.response.trim(),
      input.matchMode === 'prefix' ? 'prefix' : 'exact',
      input.enabled === false ? 0 : 1,
      now,
      now,
    ]);
    ins.free();
    this.flushMutation();

    const created = this.listCommands().find((c) => c.id === newId);
    if (!created) throw new Error('No se pudo guardar el comando en SQLite.');
    return created;
  }

  toggleCommand(id: string, enabled: boolean): BotCommandRecord | null {
    const db = this.ensureDb();
    const stmt = db.prepare('UPDATE commands SET enabled = ?, updated_at = ? WHERE id = ?');
    stmt.run([enabled ? 1 : 0, Date.now(), id]);
    stmt.free();
    this.flushMutation();
    return this.listCommands().find((c) => c.id === id) || null;
  }

  incrementCommandUsage(id: string): void {
    const db = this.ensureDb();
    const stmt = db.prepare('UPDATE commands SET usage_count = usage_count + 1, updated_at = ? WHERE id = ?');
    stmt.run([Date.now(), id]);
    stmt.free();
    this.scheduleFlush();
  }

  deleteCommand(id: string): boolean {
    const db = this.ensureDb();
    const existing = this.listCommands().find((c) => c.id === id);
    if (!existing) return false;
    if (existing.type === 'system') {
      throw new Error('Los comandos del sistema no se pueden eliminar; puedes desactivarlos si no los necesitas.');
    }
    const stmt = db.prepare('DELETE FROM commands WHERE id = ?');
    stmt.run([id]);
    stmt.free();
    this.flushMutation();
    return true;
  }

  // --- Settings ---

  getSettings(): BotSettings {
    const db = this.ensureDb();
    const stmt = db.prepare('SELECT key, value FROM settings');
    const map: Record<string, string> = {};
    while (stmt.step()) {
      const row = stmt.getAsObject() as { key: string; value: string };
      map[row.key] = row.value;
    }
    stmt.free();

    return {
      botName: map.botName || 'Hylium Bot',
      prefix: map.prefix === '/' ? '/' : '!',
      replySelf: map.replySelf !== 'false',
      replyOthers: map.replyOthers !== 'false',
      replyInGroups: map.replyInGroups !== 'false',
      replyInPrivate: map.replyInPrivate !== 'false',
      groupFilterMode: map.groupFilterMode === 'only_allowed' ? 'only_allowed' : 'all_except_blocked',
      allowedGroups: parseGroupIdListJson(map.allowedGroups),
      blockedGroups: parseGroupIdListJson(map.blockedGroups),
      autoReconnect: map.autoReconnect !== 'false',
      maxLogs: Math.max(50, Math.min(2000, Number(map.maxLogs) || 300)),
      publicTunnelUrl: map.publicTunnelUrl || '',
    };
  }

  getPermissionCutoffs(): PermissionCutoffs {
    const db = this.ensureDb();
    const stmt = db.prepare("SELECT value FROM settings WHERE key = 'permissionCutoffs'");
    let raw: string | null = null;
    if (stmt.step()) {
      const row = stmt.getAsObject() as { value?: string };
      raw = row.value || null;
    }
    stmt.free();

    const empty: PermissionCutoffs = {
      replySelf: 0,
      replyOthers: 0,
      replyInGroups: 0,
      replyInPrivate: 0,
      groupsGlobal: 0,
      groups: {},
    };
    if (!raw) return empty;

    try {
      const parsed = JSON.parse(raw) as Partial<PermissionCutoffs>;
      const cleanGroups: Record<string, number> = {};
      if (parsed.groups && typeof parsed.groups === 'object') {
        for (const [jid, ts] of Object.entries(parsed.groups)) {
          const validJid = normalizeGroupJid(jid);
          if (validJid && typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
            cleanGroups[validJid] = Math.floor(ts);
          }
        }
      }
      return {
        replySelf: Number.isFinite(Number(parsed.replySelf)) ? Math.max(0, Math.floor(Number(parsed.replySelf))) : 0,
        replyOthers: Number.isFinite(Number(parsed.replyOthers)) ? Math.max(0, Math.floor(Number(parsed.replyOthers))) : 0,
        replyInGroups: Number.isFinite(Number(parsed.replyInGroups)) ? Math.max(0, Math.floor(Number(parsed.replyInGroups))) : 0,
        replyInPrivate: Number.isFinite(Number(parsed.replyInPrivate)) ? Math.max(0, Math.floor(Number(parsed.replyInPrivate))) : 0,
        groupsGlobal: Number.isFinite(Number(parsed.groupsGlobal)) ? Math.max(0, Math.floor(Number(parsed.groupsGlobal))) : 0,
        groups: cleanGroups,
      };
    } catch {
      return empty;
    }
  }

  private savePermissionCutoffs(cutoffs: PermissionCutoffs, now: number): void {
    const db = this.ensureDb();
    // Bound per-group cutoff entries to avoid unbounded growth
    const entries = Object.entries(cutoffs.groups)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 500);
    const bounded: PermissionCutoffs = {
      ...cutoffs,
      groups: Object.fromEntries(entries),
    };
    const stmt = db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('permissionCutoffs', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    );
    stmt.run([JSON.stringify(bounded), now]);
    stmt.free();
  }

  isGroupAllowed(groupJid: string, existingSettings?: BotSettings): boolean {
    const settings = existingSettings ?? this.getSettings();
    return computeGroupAllowed(
      groupJid,
      settings.groupFilterMode,
      settings.allowedGroups,
      settings.blockedGroups
    );
  }

  setGroupPermission(groupJid: string, allowed: boolean): BotSettings {
    const valid = normalizeGroupJid(groupJid);
    if (!valid) {
      throw new Error('Identificador de grupo inválido.');
    }
    const current = this.getSettings();
    if (current.groupFilterMode === 'only_allowed') {
      const nextAllowed = new Set(current.allowedGroups);
      if (allowed) {
        nextAllowed.add(valid);
      } else {
        nextAllowed.delete(valid);
      }
      return this.updateSettings({ allowedGroups: Array.from(nextAllowed) });
    }
    const nextBlocked = new Set(current.blockedGroups);
    if (allowed) {
      nextBlocked.delete(valid);
    } else {
      nextBlocked.add(valid);
    }
    return this.updateSettings({ blockedGroups: Array.from(nextBlocked) });
  }

  updateSettings(partial: Partial<BotSettings>): BotSettings {
    const db = this.ensureDb();
    const now = Date.now();
    const prev = this.getSettings();
    const cutoffs = this.getPermissionCutoffs();
    let cutoffsChanged = false;
    const entries: Array<[string, string]> = [];

    if (typeof partial.botName === 'string' && partial.botName.trim()) {
      entries.push(['botName', partial.botName.trim().slice(0, 60)]);
    }
    if (partial.prefix === '!' || partial.prefix === '/') {
      entries.push(['prefix', partial.prefix]);
    }
    if (typeof partial.replySelf === 'boolean') {
      if (!prev.replySelf && partial.replySelf) {
        cutoffs.replySelf = now;
        cutoffsChanged = true;
      }
      entries.push(['replySelf', String(partial.replySelf)]);
    }
    if (typeof partial.replyOthers === 'boolean') {
      if (!prev.replyOthers && partial.replyOthers) {
        cutoffs.replyOthers = now;
        cutoffsChanged = true;
      }
      entries.push(['replyOthers', String(partial.replyOthers)]);
    }
    if (typeof partial.replyInGroups === 'boolean') {
      if (!prev.replyInGroups && partial.replyInGroups) {
        cutoffs.replyInGroups = now;
        cutoffsChanged = true;
      }
      entries.push(['replyInGroups', String(partial.replyInGroups)]);
    }
    if (typeof partial.replyInPrivate === 'boolean') {
      if (!prev.replyInPrivate && partial.replyInPrivate) {
        cutoffs.replyInPrivate = now;
        cutoffsChanged = true;
      }
      entries.push(['replyInPrivate', String(partial.replyInPrivate)]);
    }

    const nextMode: GroupFilterMode =
      partial.groupFilterMode === 'only_allowed' || partial.groupFilterMode === 'all_except_blocked'
        ? partial.groupFilterMode
        : prev.groupFilterMode;
    const nextAllowed =
      partial.allowedGroups !== undefined ? sanitizeGroupIdList(partial.allowedGroups) : prev.allowedGroups;
    const nextBlocked =
      partial.blockedGroups !== undefined ? sanitizeGroupIdList(partial.blockedGroups) : prev.blockedGroups;

    if (partial.groupFilterMode !== undefined) {
      entries.push(['groupFilterMode', nextMode]);
    }
    if (partial.allowedGroups !== undefined) {
      entries.push(['allowedGroups', JSON.stringify(nextAllowed)]);
    }
    if (partial.blockedGroups !== undefined) {
      entries.push(['blockedGroups', JSON.stringify(nextBlocked)]);
    }

    // Track cutoff timestamps whenever group permissions transition from blocked -> allowed
    if (prev.groupFilterMode === 'only_allowed' && nextMode === 'all_except_blocked') {
      cutoffs.groupsGlobal = now;
      cutoffsChanged = true;
    }

    const touchedGroups = new Set<string>([
      ...prev.allowedGroups,
      ...prev.blockedGroups,
      ...nextAllowed,
      ...nextBlocked,
    ]);
    for (const jid of touchedGroups) {
      const wasAllowed = computeGroupAllowed(jid, prev.groupFilterMode, prev.allowedGroups, prev.blockedGroups);
      const isNowAllowed = computeGroupAllowed(jid, nextMode, nextAllowed, nextBlocked);
      if (!wasAllowed && isNowAllowed) {
        cutoffs.groups[jid] = now;
        cutoffsChanged = true;
      }
    }

    if (typeof partial.autoReconnect === 'boolean') {
      entries.push(['autoReconnect', String(partial.autoReconnect)]);
    }
    if (typeof partial.maxLogs === 'number' && !Number.isNaN(partial.maxLogs)) {
      entries.push(['maxLogs', String(Math.max(50, Math.min(2000, Math.floor(partial.maxLogs))))]);
    }
    if (typeof partial.publicTunnelUrl === 'string') {
      entries.push(['publicTunnelUrl', partial.publicTunnelUrl.trim().slice(0, 200)]);
    }

    for (const [key, value] of entries) {
      const stmt = db.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      );
      stmt.run([key, value, now]);
      stmt.free();
    }

    if (cutoffsChanged) {
      this.savePermissionCutoffs(cutoffs, now);
    }

    this.flushMutation();
    return this.getSettings();
  }

  // --- Activity Logs ---

  addLog(entry: {
    level: 'info' | 'command' | 'warn' | 'error';
    source: 'whatsapp' | 'panel' | 'system';
    command?: string | null;
    sender?: string | null;
    summary: string;
    latencyMs?: number | null;
  }): BotLogRecord {
    const db = this.ensureDb();
    const now = Date.now();

    const ins = db.prepare(
      `INSERT INTO logs (level, source, command, sender, summary, latency_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    ins.run([
      entry.level,
      entry.source,
      entry.command ?? null,
      entry.sender ?? null,
      entry.summary,
      entry.latencyMs ?? null,
      now,
    ]);
    ins.free();

    const idStmt = db.prepare('SELECT last_insert_rowid() as id');
    idStmt.step();
    const insertedId = Number((idStmt.getAsObject() as { id?: number }).id || 0);
    idStmt.free();

    // Trim logs beyond maxLogs retention
    const settings = this.getSettings();
    const trimStmt = db.prepare(
      `DELETE FROM logs WHERE id NOT IN (SELECT id FROM logs ORDER BY id DESC LIMIT ?)`
    );
    trimStmt.run([settings.maxLogs]);
    trimStmt.free();

    this.scheduleFlush();

    const record: BotLogRecord = {
      id: insertedId,
      level: entry.level,
      source: entry.source,
      command: entry.command ?? null,
      sender: entry.sender ?? null,
      summary: entry.summary,
      latencyMs: entry.latencyMs ?? null,
      createdAt: now,
    };

    this.logListeners.forEach((cb) => {
      try {
        cb(record);
      } catch {
        // Ignore subscriber error
      }
    });

    return record;
  }

  listLogs(limit: number = 150): BotLogRecord[] {
    const db = this.ensureDb();
    const safeLimit = Math.max(1, Math.min(500, limit));
    const stmt = db.prepare(
      'SELECT id, level, source, command, sender, summary, latency_ms, created_at FROM logs ORDER BY id DESC LIMIT ?'
    );
    stmt.bind([safeLimit]);
    const rows: BotLogRecord[] = [];
    while (stmt.step()) {
      const r = stmt.getAsObject() as Record<string, any>;
      rows.push({
        id: Number(r.id),
        level: (r.level as BotLogRecord['level']) || 'info',
        source: (r.source as BotLogRecord['source']) || 'system',
        command: r.command ? String(r.command) : null,
        sender: r.sender ? String(r.sender) : null,
        summary: String(r.summary || ''),
        latencyMs: r.latency_ms !== null && r.latency_ms !== undefined ? Number(r.latency_ms) : null,
        createdAt: Number(r.created_at),
      });
    }
    stmt.free();
    return rows;
  }

  clearLogs(): void {
    const db = this.ensureDb();
    db.run('DELETE FROM logs;');
    this.flushMutation();
  }

  subscribeLogs(listener: (log: BotLogRecord) => void): () => void {
    this.logListeners.add(listener);
    return () => {
      this.logListeners.delete(listener);
    };
  }
}

export const sqliteStore = new LocalSqliteStore();
