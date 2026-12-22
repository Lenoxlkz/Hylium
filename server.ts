import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { resolveBestTempDir } from './server/chunkedDownload.js';
import { logPlatformCookieSummary } from './server/cookieUtils.js';
import { sqliteStore, normalizeGroupJid, sanitizeGroupIdList } from './server/db.js';
import { botManager } from './server/botManager.js';

dotenv.config();
resolveBestTempDir(true);
logPlatformCookieSummary();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json());

// --- Health & Bot Status Endpoints ---

app.get('/api/gateway/health', async (_req, res) => {
  try {
    await botManager.init();
    const probe = await botManager.measureLatency();
    const bot = botManager.getStatus();
    res.json({
      ok: probe.ok,
      statusText: probe.statusText,
      latencyMs: probe.latencyMs,
      socketConnected: probe.socketConnected,
      bot,
    });
  } catch {
    res.status(500).json({
      ok: false,
      statusText: 'Indisponible',
      latencyMs: 0,
      socketConnected: false,
    });
  }
});

app.get('/api/bot/status', async (_req, res) => {
  try {
    await botManager.init();
    res.json({
      success: true,
      bot: botManager.getStatus(),
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'Error leyendo estado del bot.',
    });
  }
});

app.post('/api/bot/ping', async (_req, res) => {
  try {
    await botManager.init();
    const probe = await botManager.measureLatency();
    res.json({
      success: true,
      ...probe,
      bot: botManager.getStatus(),
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'Error al medir latencia.',
    });
  }
});

app.post('/api/bot/pair', async (req, res) => {
  try {
    const { phoneNumber } = req.body || {};
    if (!phoneNumber || typeof phoneNumber !== 'string') {
      res.status(400).json({
        success: false,
        error: 'El número de teléfono es obligatorio.',
      });
      return;
    }

    const bot = await botManager.requestPairing(phoneNumber);
    res.json({
      success: true,
      bot,
    });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || 'No se pudo iniciar la vinculación con WhatsApp.',
    });
  }
});

app.post('/api/bot/reconnect', async (_req, res) => {
  try {
    const bot = await botManager.reconnect();
    res.json({
      success: true,
      bot,
    });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || 'No se pudo reconectar la sesión guardada.',
    });
  }
});

app.post('/api/bot/logout', async (req, res) => {
  try {
    const clearAuth = Boolean(req.body?.clearAuth);
    const bot = await botManager.disconnect(clearAuth);
    res.json({
      success: true,
      bot,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'Error al desconectar el bot.',
    });
  }
});

// Unified SSE stream for real-time bot status + SQLite logs
app.get('/api/bot/stream', async (req, res) => {
  await botManager.init();

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const sendEvent = (eventName: string, payload: unknown) => {
    try {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch {
      // Ignore broken pipe
    }
  };

  sendEvent('status', botManager.getStatus());

  const unsubStatus = botManager.subscribeStatus((statusSnapshot) => {
    sendEvent('status', statusSnapshot);
  });

  const unsubLogs = botManager.subscribeLogs((logEntry) => {
    sendEvent('log', logEntry);
  });

  const heartbeat = setInterval(() => {
    try {
      res.write(': heartbeat\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubStatus();
    unsubLogs();
  });
});

// --- Commands CRUD & Simulator ---

app.get('/api/commands', async (_req, res) => {
  try {
    await botManager.init();
    res.json({
      success: true,
      commands: sqliteStore.listCommands(),
      prefix: sqliteStore.getSettings().prefix,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'Error consultando comandos en SQLite.',
    });
  }
});

app.post('/api/commands', async (req, res) => {
  try {
    await botManager.init();
    const { id, trigger, category, description, response, matchMode, enabled } = req.body || {};
    const saved = sqliteStore.upsertCommand({
      id: typeof id === 'string' ? id : undefined,
      trigger: String(trigger || ''),
      category: typeof category === 'string' ? category : 'general',
      description: typeof description === 'string' ? description : '',
      response: String(response || ''),
      matchMode: matchMode === 'prefix' ? 'prefix' : 'exact',
      enabled: enabled !== false,
    });

    sqliteStore.addLog({
      level: 'info',
      source: 'panel',
      command: `${sqliteStore.getSettings().prefix}${saved.trigger}`,
      summary: id
        ? `Comando "${saved.trigger}" actualizado en SQLite.`
        : `Nuevo comando "${saved.trigger}" creado en SQLite.`,
    });

    res.json({
      success: true,
      command: saved,
      commands: sqliteStore.listCommands(),
    });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || 'No se pudo guardar el comando.',
    });
  }
});

app.patch('/api/commands/:id/toggle', async (req, res) => {
  try {
    await botManager.init();
    const { id } = req.params;
    const enabled = Boolean(req.body?.enabled);
    const updated = sqliteStore.toggleCommand(id, enabled);
    if (!updated) {
      res.status(404).json({ success: false, error: 'Comando no encontrado.' });
      return;
    }

    sqliteStore.addLog({
      level: 'info',
      source: 'panel',
      command: `${sqliteStore.getSettings().prefix}${updated.trigger}`,
      summary: `Comando "${updated.trigger}" ${enabled ? 'activado' : 'desactivado'}.`,
    });

    res.json({
      success: true,
      command: updated,
      commands: sqliteStore.listCommands(),
    });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || 'No se pudo cambiar el estado del comando.',
    });
  }
});

app.delete('/api/commands/:id', async (req, res) => {
  try {
    await botManager.init();
    const { id } = req.params;
    const deleted = sqliteStore.deleteCommand(id);
    if (!deleted) {
      res.status(404).json({ success: false, error: 'Comando no encontrado.' });
      return;
    }

    sqliteStore.addLog({
      level: 'warn',
      source: 'panel',
      summary: `Comando personalizado (${id}) eliminado de SQLite.`,
    });

    res.json({
      success: true,
      commands: sqliteStore.listCommands(),
    });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || 'No se pudo eliminar el comando.',
    });
  }
});

app.post('/api/commands/test', async (req, res) => {
  try {
    const input = String(req.body?.input || '').trim();
    if (!input) {
      res.status(400).json({
        success: false,
        error: 'Escribe un comando para probar (ejemplo: !ping).',
      });
      return;
    }
    const result = await botManager.testCommandExecution(input);
    res.json({
      success: true,
      ...result,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'Error ejecutando prueba del comando.',
    });
  }
});

// --- Logs Endpoints ---

app.get('/api/logs', async (req, res) => {
  try {
    await botManager.init();
    const limit = Number(req.query.limit) || 150;
    res.json({
      success: true,
      logs: sqliteStore.listLogs(limit),
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'Error leyendo historial de SQLite.',
    });
  }
});

app.delete('/api/logs', async (_req, res) => {
  try {
    await botManager.init();
    sqliteStore.clearLogs();
    sqliteStore.addLog({
      level: 'info',
      source: 'panel',
      summary: 'Historial de actividad limpiado por el usuario.',
    });
    res.json({
      success: true,
      logs: sqliteStore.listLogs(150),
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'No se pudo limpiar el historial.',
    });
  }
});

app.get('/api/logs/export', async (_req, res) => {
  try {
    await botManager.init();
    const logs = sqliteStore.listLogs(500);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="whatsapp-bot-logs.json"');
    res.send(JSON.stringify({ exportedAt: new Date().toISOString(), count: logs.length, logs }, null, 2));
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'No se pudieron exportar los logs.',
    });
  }
});

// --- Settings & Diagnostics Endpoints ---

app.get('/api/settings', async (_req, res) => {
  try {
    await botManager.init();
    res.json({
      success: true,
      settings: sqliteStore.getSettings(),
      diagnostics: sqliteStore.getDatabaseDiagnostics(),
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'Error leyendo ajustes.',
    });
  }
});

app.patch('/api/settings', async (req, res) => {
  try {
    await botManager.init();
    const settings = sqliteStore.updateSettings(req.body || {});
    sqliteStore.addLog({
      level: 'info',
      source: 'panel',
      summary: `Ajustes actualizados en SQLite (prefijo "${settings.prefix}", bot "${settings.botName}").`,
    });
    res.json({
      success: true,
      settings,
      diagnostics: sqliteStore.getDatabaseDiagnostics(),
    });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || 'No se pudieron guardar los ajustes.',
    });
  }
});

// --- WhatsApp Groups & Per-Group Permissions ---

app.get('/api/bot/groups', async (req, res) => {
  try {
    await botManager.init();
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const snapshot = await botManager.listParticipatingGroups(forceRefresh);
    const settings = sqliteStore.getSettings();
    res.json({
      success: true,
      ...snapshot,
      settings,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'No se pudieron obtener los grupos de WhatsApp.',
    });
  }
});

app.patch('/api/bot/groups', async (req, res) => {
  try {
    await botManager.init();
    const body = req.body || {};

    let updatedSettings = sqliteStore.getSettings();
    let logSummary = 'Preferencias de grupos actualizadas.';

    if (body.groupId !== undefined) {
      const validId = normalizeGroupJid(body.groupId);
      if (!validId || typeof body.allowed !== 'boolean') {
        res.status(400).json({
          success: false,
          error: 'Se requiere un groupId válido (@g.us) y un valor booleano en allowed.',
        });
        return;
      }
      updatedSettings = sqliteStore.setGroupPermission(validId, body.allowed);
      logSummary = `Grupo ${validId} ${body.allowed ? 'permitido' : 'bloqueado'} para respuestas de terceros.`;
    } else {
      const patch: Parameters<typeof sqliteStore.updateSettings>[0] = {};
      if (body.groupFilterMode === 'all_except_blocked' || body.groupFilterMode === 'only_allowed') {
        patch.groupFilterMode = body.groupFilterMode;
      } else if (body.groupFilterMode !== undefined) {
        res.status(400).json({
          success: false,
          error: 'Modo de filtro de grupos no válido.',
        });
        return;
      }
      if (body.allowedGroups !== undefined) {
        if (!Array.isArray(body.allowedGroups)) {
          res.status(400).json({ success: false, error: 'allowedGroups debe ser un arreglo.' });
          return;
        }
        patch.allowedGroups = sanitizeGroupIdList(body.allowedGroups);
      }
      if (body.blockedGroups !== undefined) {
        if (!Array.isArray(body.blockedGroups)) {
          res.status(400).json({ success: false, error: 'blockedGroups debe ser un arreglo.' });
          return;
        }
        patch.blockedGroups = sanitizeGroupIdList(body.blockedGroups);
      }
      if (Object.keys(patch).length === 0) {
        res.status(400).json({
          success: false,
          error: 'No se recibieron cambios válidos para los permisos de grupos.',
        });
        return;
      }
      updatedSettings = sqliteStore.updateSettings(patch);
      logSummary =
        updatedSettings.groupFilterMode === 'only_allowed'
          ? `Filtro de grupos: solo permitidos (${updatedSettings.allowedGroups.length}).`
          : `Filtro de grupos: todos excepto bloqueados (${updatedSettings.blockedGroups.length}).`;
    }

    sqliteStore.addLog({
      level: 'info',
      source: 'panel',
      summary: logSummary,
    });

    const snapshot = await botManager.listParticipatingGroups(false);
    res.json({
      success: true,
      ...snapshot,
      settings: updatedSettings,
    });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || 'No se pudieron actualizar los permisos de grupos.',
    });
  }
});

// --- Wallpaper Resolver (pin.it / Pinterest / direct image) ---

app.get('/api/wallpaper/resolve', async (req, res) => {
  const rawUrl = ((req.query.url as string) || '').trim();
  if (!rawUrl) {
    res.status(400).json({ success: false, error: 'URL requerida.' });
    return;
  }

  try {
    if (
      rawUrl.includes('i.pinimg.com') &&
      (rawUrl.endsWith('.jpg') || rawUrl.endsWith('.png') || rawUrl.endsWith('.webp'))
    ) {
      res.json({ success: true, imageUrl: rawUrl });
      return;
    }

    if (rawUrl.includes('pin.it') || rawUrl.includes('pinterest.')) {
      const pinRes = await fetch(rawUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
        },
        redirect: 'follow',
      });

      const html = await pinRes.text();

      const ogMatch =
        html.match(/property="og:image"\s+content="([^"]+)"/) ||
        html.match(/content="([^"]+)"\s+property="og:image"/) ||
        html.match(/name="twitter:image:src"\s+content="([^"]+)"/);

      if (ogMatch && ogMatch[1]) {
        res.json({ success: true, imageUrl: ogMatch[1] });
        return;
      }

      const pinimgMatches = html.match(
        /https:\/\/i\.pinimg\.com\/(?:originals|736x)\/[^\s"'\<\>]+\.(?:jpg|png|webp)/gi
      );
      if (pinimgMatches && pinimgMatches.length > 0) {
        res.json({ success: true, imageUrl: pinimgMatches[0] });
        return;
      }

      res.status(404).json({
        success: false,
        error: 'No se pudo extraer la imagen del enlace de Pinterest.',
      });
      return;
    }

    res.json({ success: true, imageUrl: rawUrl });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Error resolviendo la imagen.' });
  }
});

// --- Graceful SQLite Flush on Shutdown ---

const handleShutdown = () => {
  sqliteStore.flushNow(true);
  process.exit(0);
};
process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);

// --- Vite Middleware / Static Production Server ---

async function startServer() {
  await botManager.init();
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null,
        ws: { server: httpServer },
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const localDist = path.resolve(__dirname, 'dist');
    const distPath = fs.existsSync(localDist) ? localDist : path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.resolve(distPath, 'index.html');
      if (!fs.existsSync(indexFile)) {
        res.status(500).send('Falta compilar el frontend. Ejecuta "npm run build" antes de iniciar.');
        return;
      }
      res.sendFile(indexFile);
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`WhatsApp Bot Bridge server running at http://0.0.0.0:${PORT}`);
  });
}

startServer();
