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

export interface BotSettings {
  botName: string;
  prefix: '!' | '/';
  replySelf: boolean;
  replyOthers: boolean;
  replyInGroups: boolean;
  replyInPrivate: boolean;
  autoReconnect: boolean;
  maxLogs: number;
  publicTunnelUrl: string;
}

class LocalSqliteStore {
  private db: SqlJsDatabase | null = null;
  private dbPath: string;
  private initPromise: Promise<void> | null = null;
  private flushTimer: NodeJS.Timeout | null = null;
  private isDirty = false;
  private lastWriteError: string | null = null;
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
      this.flushNow();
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
      botName: 'WhatsApp Bot Bridge',
      prefix: process.env.BOT_DEFAULT_PREFIX === '/' ? '/' : '!',
      replySelf: 'true',
      replyOthers: 'true',
      replyInGroups: 'true',
      replyInPrivate: 'true',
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
        description: 'Mide la latencia en tiempo real del servidor y el socket de WhatsApp.',
        response: 'Pong! Latencia actual: {latencia} ms | Hora servidor: {hora}',
      },
      {
        id: 'sys-status',
        trigger: 'status',
        category: 'bot',
        description: 'Muestra estado del servidor Android/Node, uso de RAM, SQLite y comandos procesados.',
        response:
          'Estado de {bot}\n• Estado: Activo Online\n• Latencia: {latencia} ms\n• Tiempo activo: {uptime}\n• Memoria Node: {ram}\n• Entorno: {entorno}',
      },
      {
        id: 'sys-uptime',
        trigger: 'uptime',
        category: 'bot',
        description: 'Muestra cuánto tiempo lleva encendido el bot sin interrupciones.',
        response: 'Tiempo de actividad continuo: {uptime} (SQLite local activo)',
      },
      {
        id: 'sys-ayuda',
        trigger: 'ayuda',
        category: 'bot',
        description: 'Lista automáticamente todos los comandos activos agrupados por tema.',
        response: 'Comandos disponibles con prefijo "{prefijo}":\n{lista_comandos}',
      },
      {
        id: 'sys-perfil',
        trigger: 'perfil',
        category: 'perfil',
        description: 'Muestra los datos detectados del usuario y contexto del bot.',
        response:
          'Perfil de {nombre}\n• Bot conectado: {bot}\n• Prefijo activo: {prefijo}\n• Latencia de respuesta: {latencia} ms\n• Hora servidor: {hora}',
      },
      {
        id: 'sys-yt',
        trigger: 'yt',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Busca videos en YouTube y devuelve enlaces listos. Uso: {prefijo}yt <búsqueda>',
        response: 'Uso: {prefijo}yt <término de búsqueda en YouTube>',
      },
      {
        id: 'sys-ytv',
        trigger: 'ytv',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Descarga YouTube y lo envía como video nativo de WhatsApp (alias: video, ytmp4).',
        response: 'Uso: {prefijo}ytv <enlace de YouTube o nombre del video>',
      },
      {
        id: 'sys-yta',
        trigger: 'yta',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Extrae audio de YouTube y lo envía como Nota de Voz PTT (alias: audio, voz, ytmp3).',
        response: 'Uso: {prefijo}yta <enlace de YouTube o canción>',
      },
      {
        id: 'sys-play',
        trigger: 'play',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Busca música o audio en YouTube por nombre y lo envía como Nota de Voz.',
        response: 'Uso: {prefijo}play <nombre de la canción o video>',
      },
      {
        id: 'sys-tt',
        trigger: 'tt',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Descarga videos TikTok sin marca de agua o fotos/banners en carrusel horizontal (alias: tiktok, ttv, ttfotos).',
        response: 'Uso: {prefijo}tt <enlace de TikTok>',
      },
      {
        id: 'sys-tta',
        trigger: 'tta',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Extrae el audio de TikTok y lo envía como Nota de Voz PTT (alias: ttaudio, ttvoz).',
        response: 'Uso: {prefijo}tta <enlace de TikTok>',
      },
      {
        id: 'sys-x',
        trigger: 'x',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Descarga fotos, videos o GIFs de X (Twitter); varias fotos/videos se envían en carrusel horizontal (alias: tw, twitter, xv, xfotos).',
        response: 'Uso: {prefijo}x <enlace de X/Twitter>',
      },
      {
        id: 'sys-xa',
        trigger: 'xa',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Extrae el audio de un video de X (Twitter) y lo envía como Nota de Voz PTT (alias: xaudio, xvoz, twa).',
        response: 'Uso: {prefijo}xa <enlace de X/Twitter>',
      },
      {
        id: 'sys-ig',
        trigger: 'ig',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Descarga fotos, videos, reels y carruseles (fotos/videos) de Instagram en WhatsApp (alias: instagram, insta, reel, igfotos).',
        response: 'Uso: {prefijo}ig <enlace de Instagram>',
      },
      {
        id: 'sys-iga',
        trigger: 'iga',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Extrae el audio de Instagram (reels/videos o posts con IG_COOKIES_B64) como Nota de Voz PTT (alias: igaudio, igvoz).',
        response: 'Uso: {prefijo}iga <enlace de Instagram>',
      },
      {
        id: 'sys-fb',
        trigger: 'fb',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Descarga fotos, videos, reels y carruseles de Facebook en WhatsApp (alias: facebook, fbv, fbfotos, fbreel).',
        response: 'Uso: {prefijo}fb <enlace de Facebook>',
      },
      {
        id: 'sys-fba',
        trigger: 'fba',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Extrae el audio de Facebook (reels/videos y posts de fotos con audio) como Nota de Voz PTT (alias: fbaudio, fbvoz).',
        response: 'Uso: {prefijo}fba <enlace de Facebook>',
      },
      {
        id: 'sys-sp',
        trigger: 'sp',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Descarga o busca canciones y álbumes de Spotify (con detector SP_COOKIES_B64 y respaldo público/YouTube; máx. 10 por tanda).',
        response: 'Uso: {prefijo}sp <enlace, canción o album nombre> | {prefijo}sp <1, 3, 5> | {prefijo}sp lista | {prefijo}sp estado | {prefijo}sp cancelar',
      },
      {
        id: 'sys-pin',
        trigger: 'pin',
        category: 'descargas',
        matchMode: 'prefix',
        description: 'Descarga fotos, videos y carruseles de Pinterest o busca pines por texto en carrusel (alias: pinterest, pindl, pinsearch, pinbuscar).',
        response: 'Uso: {prefijo}pin <enlace de Pinterest o búsqueda>',
      },
      {
        id: 'sys-permisos',
        trigger: 'permisos',
        category: 'moderacion',
        matchMode: 'prefix',
        description: 'Solo propietario: activa/desactiva respuestas a otros, grupos o chats privados (on/off).',
        response: 'Uso (solo propietario): {prefijo}permisos [otros|grupos|privado|propios] [on|off]',
      },
    ];

    for (const cmd of systemCommands) {
      const stmt = db.prepare('SELECT id FROM commands WHERE id = ? OR trigger = ?');
      stmt.bind([cmd.id, cmd.trigger]);
      const exists = stmt.step();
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
        'Saludo de bienvenida personalizado para probar respuestas del bot.',
        'Hola {nombre}! Soy {bot}, ejecutándome en modo autoalojado. Escribe {prefijo}ayuda para ver los comandos.',
        now,
        now,
      ]);
      ins.free();
    }
  }

  scheduleFlush(): void {
    this.isDirty = true;
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushNow();
    }, 150);
  }

  flushNow(): void {
    if (!this.db) return;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    try {
      const data = this.db.export();
      const buffer = Buffer.from(data);
      const tmpPath = `${this.dbPath}.tmp`;
      fs.writeFileSync(tmpPath, buffer);
      fs.renameSync(tmpPath, this.dbPath);
      this.isDirty = false;
      this.lastWriteError = null;
    } catch (err: any) {
      this.lastWriteError = err?.message || 'Error escribiendo archivo SQLite';
      console.error('[SQLite] Flush error:', err);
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
    this.flushNow();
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
    this.flushNow();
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
        this.flushNow();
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
    this.flushNow();

    const created = this.listCommands().find((c) => c.id === newId);
    if (!created) throw new Error('No se pudo guardar el comando en SQLite.');
    return created;
  }

  toggleCommand(id: string, enabled: boolean): BotCommandRecord | null {
    const db = this.ensureDb();
    const stmt = db.prepare('UPDATE commands SET enabled = ?, updated_at = ? WHERE id = ?');
    stmt.run([enabled ? 1 : 0, Date.now(), id]);
    stmt.free();
    this.flushNow();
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
    this.flushNow();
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
      botName: map.botName || 'WhatsApp Bot Bridge',
      prefix: map.prefix === '/' ? '/' : '!',
      replySelf: map.replySelf !== 'false',
      replyOthers: map.replyOthers !== 'false',
      replyInGroups: map.replyInGroups !== 'false',
      replyInPrivate: map.replyInPrivate !== 'false',
      autoReconnect: map.autoReconnect !== 'false',
      maxLogs: Math.max(50, Math.min(2000, Number(map.maxLogs) || 300)),
      publicTunnelUrl: map.publicTunnelUrl || '',
    };
  }

  updateSettings(partial: Partial<BotSettings>): BotSettings {
    const db = this.ensureDb();
    const now = Date.now();
    const entries: Array<[string, string]> = [];

    if (typeof partial.botName === 'string' && partial.botName.trim()) {
      entries.push(['botName', partial.botName.trim().slice(0, 60)]);
    }
    if (partial.prefix === '!' || partial.prefix === '/') {
      entries.push(['prefix', partial.prefix]);
    }
    if (typeof partial.replySelf === 'boolean') {
      entries.push(['replySelf', String(partial.replySelf)]);
    }
    if (typeof partial.replyOthers === 'boolean') {
      entries.push(['replyOthers', String(partial.replyOthers)]);
    }
    if (typeof partial.replyInGroups === 'boolean') {
      entries.push(['replyInGroups', String(partial.replyInGroups)]);
    }
    if (typeof partial.replyInPrivate === 'boolean') {
      entries.push(['replyInPrivate', String(partial.replyInPrivate)]);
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

    this.flushNow();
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
    this.flushNow();
  }

  subscribeLogs(listener: (log: BotLogRecord) => void): () => void {
    this.logListeners.add(listener);
    return () => {
      this.logListeners.delete(listener);
    };
  }
}

export const sqliteStore = new LocalSqliteStore();
