import React, { useState, useEffect } from 'react';
import {
  Save,
  Check,
  Database,
  Server,
  Copy,
  AlertTriangle,
  Globe,
  FileKey2,
  Upload,
  Trash2,
  Shield,
} from 'lucide-react';
import type { BotPublicStatus, BotSettings } from '../types/bot';

interface SettingsTabProps {
  settings: BotSettings;
  botStatus: BotPublicStatus | null;
  onSettingsSaved: (next: BotSettings) => void;
}

export const SettingsTab: React.FC<SettingsTabProps> = ({
  settings,
  botStatus,
  onSettingsSaved,
}) => {
  const [botName, setBotName] = useState(settings.botName);
  const [prefix, setPrefix] = useState<'!' | '/'>(settings.prefix);
  const [replySelf, setReplySelf] = useState(settings.replySelf);
  const [replyOthers, setReplyOthers] = useState(settings.replyOthers);
  const [replyInGroups, setReplyInGroups] = useState(settings.replyInGroups);
  const [replyInPrivate, setReplyInPrivate] = useState(settings.replyInPrivate);
  const [autoReconnect, setAutoReconnect] = useState(settings.autoReconnect);
  const [maxLogs, setMaxLogs] = useState(settings.maxLogs);
  const [publicTunnelUrl, setPublicTunnelUrl] = useState(settings.publicTunnelUrl);

  const [saving, setSaving] = useState(false);
  const [savedBanner, setSavedBanner] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [cookieInput, setCookieInput] = useState('');
  const [cookieError, setCookieError] = useState<string | null>(null);
  const [cookieResult, setCookieResult] = useState<{
    count: number;
    hasSapisid: boolean;
    hasSid: boolean;
    hasLoginInfo: boolean;
    hasExactDesktopSapisid: boolean;
    headerLine: string;
    b64Line: string;
    domains: string[];
  } | null>(null);

  useEffect(() => {
    setBotName(settings.botName);
    setPrefix(settings.prefix);
    setReplySelf(settings.replySelf);
    setReplyOthers(settings.replyOthers);
    setReplyInGroups(settings.replyInGroups);
    setReplyInPrivate(settings.replyInPrivate);
    setAutoReconnect(settings.autoReconnect);
    setMaxLogs(settings.maxLogs);
    setPublicTunnelUrl(settings.publicTunnelUrl);
  }, [settings]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSaving(true);
    setSavedBanner(false);

    try {
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          botName,
          prefix,
          replySelf,
          replyOthers,
          replyInGroups,
          replyInPrivate,
          autoReconnect,
          maxLogs: Number(maxLogs),
          publicTunnelUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'No se pudieron guardar los ajustes.');
      }
      if (data.settings) {
        onSettingsSaved(data.settings);
      }
      setSavedBanner(true);
      setTimeout(() => setSavedBanner(false), 2500);
    } catch (err: any) {
      setErrorMsg(err.message || 'Error guardando configuración en SQLite.');
    } finally {
      setSaving(false);
    }
  };

  const copySnippet = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const toUtf8Base64 = (text: string): string => {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  };

  const parseCookiesLocally = (raw: string) => {
    setCookieError(null);
    const trimmed = raw.trim();
    if (!trimmed) {
      setCookieResult(null);
      return;
    }

    if (/^(?:SAPISID(?:1P|3P)?HASH)\b/i.test(trimmed) && !trimmed.includes(';')) {
      setCookieResult(null);
      setCookieError(
        'Eso es una cabecera Authorization temporal (SAPISIDHASH), no un archivo cookies.txt.'
      );
      return;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const keptLines = ['# Netscape HTTP Cookie File'];
    const pairs: string[] = [];
    const names = new Set<string>();
    const domainSet = new Set<string>();

    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
      const clean = line.startsWith('#HttpOnly_') ? line.slice('#HttpOnly_'.length) : line;
      const parts = clean.split('\t');
      if (parts.length < 7) continue;

      const domain = parts[0].toLowerCase();
      if (!domain.includes('youtube.com') && !domain.includes('google.com')) continue;

      const expires = Number(parts[4] || 0);
      if (expires > 0 && expires < nowSec) continue;

      const name = parts[5].trim();
      const value = parts[6].trim();
      if (!name || !value || names.has(name)) continue;

      names.add(name);
      domainSet.add(domain);
      keptLines.push(line);
      pairs.push(`${name}=${value}`);
    }

    if (pairs.length === 0) {
      setCookieResult(null);
      setCookieError(
        'No se encontraron cookies vigentes de youtube.com en formato Netscape (separadas por tabulaciones).'
      );
      return;
    }

    const cleanNetscape = keptLines.join('\n') + '\n';
    const headerValue = pairs.join('; ');
    setCookieResult({
      count: pairs.length,
      hasSapisid:
        names.has('SAPISID') || names.has('__Secure-1PAPISID') || names.has('__Secure-3PAPISID'),
      hasExactDesktopSapisid: names.has('SAPISID'),
      hasSid: names.has('SID') || names.has('__Secure-1PSID') || names.has('__Secure-3PSID'),
      hasLoginInfo: names.has('LOGIN_INFO'),
      headerLine: `YT_COOKIES=${headerValue}`,
      b64Line: `YT_COOKIES_B64=${toUtf8Base64(cleanNetscape)}`,
      domains: Array.from(domainSet),
    });
  };

  const handleCookieFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 512 * 1024) {
      setCookieError('El archivo es demasiado grande (máximo 512 KB).');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setCookieInput(content);
      parseCookiesLocally(content);
    };
    reader.onerror = () => {
      setCookieError('No se pudo leer el archivo localmente en tu navegador.');
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const clearCookieConverter = () => {
    setCookieInput('');
    setCookieResult(null);
    setCookieError(null);
  };

  const termuxSnippet = `pkg update && pkg upgrade -y\npkg install -y git nodejs-lts ffmpeg yt-dlp cloudflared termux-api\ngit clone <TU_REPO_GITHUB>\ncd <CARPETA_REPO>\nnpm install\nnpm run build\nnpm run start:termux`;
  const tunnelSnippet = `# Segundo plano 24/7 con PM2 + Wake Lock\ntermux-wake-lock\nnpm install -g pm2\npm2 start npm --name whatsapp-bot -- run start:prod\n# Exponer HTTP a HTTPS con Cloudflare\ncloudflared tunnel --url http://127.0.0.1:3000`;

  const diag = botStatus?.diagnostics;
  const runtime = botStatus?.runtime;

  return (
    <div className="w-full max-w-4xl mx-auto space-y-5">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Bot Settings Form */}
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-2 bg-[#0b111a]/75 backdrop-blur-2xl border border-slate-700/60 rounded-3xl p-5 sm:p-6 shadow-[0_25px_60px_rgba(0,0,0,0.6)] space-y-5"
        >
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
              Configuración del Bot
            </h1>
            <p className="text-xs text-slate-300 mt-0.5">
              Preferencias persistidas en la tabla <code className="font-mono text-[#dceaff]">settings</code> de SQLite local.
            </p>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-red-950/40 border border-[#ff4d6a]/40 text-xs text-[#ff4d6a] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-medium text-slate-300 mb-1.5 block">
                Nombre del bot
              </label>
              <input
                type="text"
                value={botName}
                onChange={(e) => setBotName(e.target.value)}
                maxLength={60}
                className="w-full bg-slate-950/80 border border-slate-700/80 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-[#2ee6a8]"
                required
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-300 mb-1.5 block">
                Prefijo de comandos
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(['!', '/'] as const).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setPrefix(opt)}
                    className={`py-2.5 rounded-xl font-mono text-xs font-bold border transition cursor-pointer ${
                      prefix === opt
                        ? 'bg-[#2ee6a8]/15 border-[#2ee6a8] text-[#2ee6a8]'
                        : 'bg-slate-950/80 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    Prefijo {opt}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-medium text-slate-300 mb-1.5 block">
                Máximo de logs en SQLite
              </label>
              <input
                type="number"
                min={50}
                max={2000}
                value={maxLogs}
                onChange={(e) => setMaxLogs(Number(e.target.value))}
                className="w-full bg-slate-950/80 border border-slate-700/80 rounded-xl px-3.5 py-2.5 text-xs font-mono text-white focus:outline-none focus:border-[#2ee6a8]"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-300 mb-1.5 block flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-slate-400" />
                <span>URL pública del túnel (opcional)</span>
              </label>
              <input
                type="url"
                value={publicTunnelUrl}
                onChange={(e) => setPublicTunnelUrl(e.target.value)}
                placeholder="https://bot.tudominio.com"
                className="w-full bg-slate-950/80 border border-slate-700/80 rounded-xl px-3.5 py-2.5 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-[#2ee6a8]"
              />
            </div>
          </div>

          <div className="space-y-3 pt-1">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#dceaff] pt-1">
              <Shield className="w-3.5 h-3.5 text-[#2ee6a8]" />
              <span>Permisos de respuesta (también por WhatsApp con {prefix}permisos)</span>
            </div>

            <div className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800/80">
              <div>
                <div className="text-xs font-semibold text-white">Responder a otros usuarios</div>
                <div className="text-[11px] text-slate-400">
                  Si está OFF, el bot ignora los comandos de terceros y solo te responde a ti.
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={replyOthers}
                onClick={() => setReplyOthers(!replyOthers)}
                className={`w-10 h-5 rounded-full transition-colors p-0.5 cursor-pointer shrink-0 ${
                  replyOthers ? 'bg-[#2ee6a8]' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-[#06090e] transition-transform ${
                    replyOthers ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800/80">
                <div className="pr-2">
                  <div className="text-xs font-semibold text-white">Permitir en grupos</div>
                  <div className="text-[11px] text-slate-400">
                    Comandos de terceros en grupos.
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={replyInGroups}
                  onClick={() => setReplyInGroups(!replyInGroups)}
                  className={`w-10 h-5 rounded-full transition-colors p-0.5 cursor-pointer shrink-0 ${
                    replyInGroups ? 'bg-[#2ee6a8]' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-[#06090e] transition-transform ${
                      replyInGroups ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800/80">
                <div className="pr-2">
                  <div className="text-xs font-semibold text-white">Permitir en privados</div>
                  <div className="text-[11px] text-slate-400">
                    Comandos de terceros en chats 1:1.
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={replyInPrivate}
                  onClick={() => setReplyInPrivate(!replyInPrivate)}
                  className={`w-10 h-5 rounded-full transition-colors p-0.5 cursor-pointer shrink-0 ${
                    replyInPrivate ? 'bg-[#2ee6a8]' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-[#06090e] transition-transform ${
                      replyInPrivate ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800/80">
              <div>
                <div className="text-xs font-semibold text-white">Responder mensajes propios</div>
                <div className="text-[11px] text-slate-400">
                  Permite invocar comandos como {prefix}ping desde tu propio chat de WhatsApp.
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={replySelf}
                onClick={() => setReplySelf(!replySelf)}
                className={`w-10 h-5 rounded-full transition-colors p-0.5 cursor-pointer shrink-0 ${
                  replySelf ? 'bg-[#2ee6a8]' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-[#06090e] transition-transform ${
                    replySelf ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800/80">
              <div>
                <div className="text-xs font-semibold text-white">Reconexión automática</div>
                <div className="text-[11px] text-slate-400">
                  Reabre la sesión guardada en SQLite si se reinicia el servidor Android o cae la red.
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoReconnect}
                onClick={() => setAutoReconnect(!autoReconnect)}
                className={`w-10 h-5 rounded-full transition-colors p-0.5 cursor-pointer shrink-0 ${
                  autoReconnect ? 'bg-[#2ee6a8]' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-[#06090e] transition-transform ${
                    autoReconnect ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2">
            {savedBanner ? (
              <span className="text-xs text-[#2ee6a8] font-medium flex items-center gap-1.5">
                <Check className="w-4 h-4" />
                <span>Ajustes guardados en SQLite</span>
              </span>
            ) : (
              <span />
            )}

            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl text-xs font-semibold bg-[#2ee6a8] text-[#06090e] hover:bg-[#2ee6a8]/90 transition cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Guardando...' : 'Guardar ajustes'}</span>
            </button>
          </div>
        </form>

        {/* Runtime & SQLite Diagnostics */}
        <div className="bg-[#0b111a]/75 backdrop-blur-2xl border border-slate-700/60 rounded-3xl p-5 sm:p-6 shadow-[0_25px_60px_rgba(0,0,0,0.6)] space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Database className="w-4 h-4 text-[#dceaff]" />
            <span>Diagnóstico Local</span>
          </div>

          <div className="rounded-2xl bg-slate-950/75 border border-slate-800/90 divide-y divide-slate-800/80 text-xs">
            <div className="px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-slate-400">Node.js</span>
              <span className="font-mono text-white tabular-nums">{runtime?.nodeVersion || 'N/D'}</span>
            </div>
            <div className="px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-slate-400">Arquitectura</span>
              <span className="font-mono text-slate-200">
                {runtime ? `${runtime.platform}/${runtime.arch}` : 'N/D'}
              </span>
            </div>
            <div className="px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-slate-400">RAM Node</span>
              <span className="font-mono text-[#2ee6a8] tabular-nums">
                {runtime ? `${runtime.memoryMb} MB` : 'N/D'}
              </span>
            </div>
            <div className="px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-slate-400">Archivo SQLite</span>
              <span className="font-mono text-slate-200 tabular-nums">
                {diag ? `${(diag.sizeBytes / 1024).toFixed(1)} KB` : '0 KB'}
              </span>
            </div>
            <div className="px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-slate-400">Escritura disco</span>
              <span className={`font-mono ${diag?.writable ? 'text-[#2ee6a8]' : 'text-[#ff4d6a]'}`}>
                {diag?.writable ? 'Disponible' : 'Solo lectura'}
              </span>
            </div>
            <div className="px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-slate-400">Sesión registrada</span>
              <span className={`font-mono ${diag?.authRegistered ? 'text-[#2ee6a8]' : 'text-slate-400'}`}>
                {diag?.authRegistered ? 'Sí (SQLite)' : 'No'}
              </span>
            </div>
          </div>

          {diag?.dbPath && (
            <div className="p-3 rounded-xl bg-slate-950/75 border border-slate-800 text-[11px] font-mono text-slate-400 break-all">
              {diag.dbPath}
            </div>
          )}
        </div>
      </div>

      {/* Android Termux + Caddy + Tunnel + GitHub Deployment Guide */}
      <div className="bg-[#0b111a]/75 backdrop-blur-2xl border border-slate-700/60 rounded-3xl p-5 sm:p-6 shadow-[0_25px_60px_rgba(0,0,0,0.6)] space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <Server className="w-4 h-4 text-[#2ee6a8]" />
          <span>Guía de autoalojamiento en Android (Termux + PM2 + Cloudflare Tunnel)</span>
        </div>

        <p className="text-xs text-slate-300 leading-relaxed">
          Con <strong className="text-white">Termux</strong> puedes ejecutar Node.js LTS nativo, servir el frontend y API en el puerto <code className="font-mono text-[#2ee6a8]">3000</code>, mantenerlo vivo con <code className="font-mono text-[#dceaff]">pm2</code> + <code className="font-mono text-[#dceaff]">termux-wake-lock</code> y exponerlo por HTTPS con <code className="font-mono text-[#dceaff]">cloudflared</code> sin root. Consulta el <code className="font-mono text-white">README.md</code> para la guía completa de mantenimiento.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-2xl bg-slate-950/85 border border-slate-800 p-4 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-white">1. Instalar y compilar en Termux</span>
              <button
                type="button"
                onClick={() => copySnippet('termux', termuxSnippet)}
                className="text-[11px] font-mono text-[#dceaff] hover:text-white flex items-center gap-1 cursor-pointer"
              >
                {copiedKey === 'termux' ? <Check className="w-3 h-3 text-[#2ee6a8]" /> : <Copy className="w-3 h-3" />}
                <span>{copiedKey === 'termux' ? 'Copiado' : 'Copiar'}</span>
              </button>
            </div>
            <pre className="text-[11px] font-mono text-slate-300 overflow-x-auto leading-relaxed">
              {termuxSnippet}
            </pre>
          </div>

          <div className="rounded-2xl bg-slate-950/85 border border-slate-800 p-4 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-white">2. Mantener vivo 24/7 + HTTPS</span>
              <button
                type="button"
                onClick={() => copySnippet('tunnel', tunnelSnippet)}
                className="text-[11px] font-mono text-[#dceaff] hover:text-white flex items-center gap-1 cursor-pointer"
              >
                {copiedKey === 'tunnel' ? <Check className="w-3 h-3 text-[#2ee6a8]" /> : <Copy className="w-3 h-3" />}
                <span>{copiedKey === 'tunnel' ? 'Copiado' : 'Copiar'}</span>
              </button>
            </div>
            <pre className="text-[11px] font-mono text-slate-300 overflow-x-auto leading-relaxed">
              {tunnelSnippet}
            </pre>
          </div>
        </div>
      </div>

      {/* Local-only YouTube cookies.txt converter for Altare */}
      <div className="bg-[#0b111a]/75 backdrop-blur-2xl border border-slate-700/60 rounded-3xl p-5 sm:p-6 shadow-[0_25px_60px_rgba(0,0,0,0.6)] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <FileKey2 className="w-4 h-4 text-[#2ee6a8]" />
            <span>Convertir cookies.txt a una sola línea para Altare</span>
          </div>
          <span className="text-[11px] text-slate-400">
            100% local en tu navegador · no se sube ni guarda
          </span>
        </div>

        <p className="text-xs text-slate-300 leading-relaxed">
          Sube el archivo <code className="font-mono text-white">cookies.txt</code> (exportado desde{' '}
          <strong className="text-white">www.youtube.com</strong> en escritorio con <em>Get cookies.txt LOCALLY</em>) o pégalo abajo.
          Genera una línea lista para pegar en Altare (<em>&quot;pega un archivo .env en un campo de nombre&quot;</em>).
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-slate-800 text-white hover:bg-slate-700 border border-slate-600/70 transition cursor-pointer">
            <Upload className="w-3.5 h-3.5 text-[#2ee6a8]" />
            <span>Seleccionar cookies.txt</span>
            <input
              type="file"
              accept=".txt,text/plain"
              onChange={handleCookieFileChange}
              className="hidden"
            />
          </label>
          {(cookieInput || cookieResult) && (
            <button
              type="button"
              onClick={clearCookieConverter}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium text-slate-300 hover:text-white bg-slate-900 border border-slate-700/80 transition cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Limpiar</span>
            </button>
          )}
        </div>

        <textarea
          value={cookieInput}
          onChange={(e) => {
            setCookieInput(e.target.value);
            parseCookiesLocally(e.target.value);
          }}
          placeholder="# Netscape HTTP Cookie File&#10;.youtube.com&#9;TRUE&#9;/&#9;TRUE&#9;..."
          rows={3}
          spellCheck={false}
          className="w-full bg-slate-950/85 border border-slate-800 rounded-2xl px-3.5 py-2.5 text-[11px] font-mono text-slate-200 placeholder-slate-600 focus:outline-none focus:border-[#2ee6a8]"
        />

        {cookieError && (
          <div className="p-3 rounded-xl bg-red-950/40 border border-[#ff4d6a]/40 text-xs text-[#ff4d6a] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{cookieError}</span>
          </div>
        )}

        {cookieResult && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-3 text-[11px] font-mono">
              <span className="text-[#2ee6a8]">{cookieResult.count} cookies vigentes</span>
              <span className={cookieResult.hasSapisid ? 'text-[#2ee6a8]' : 'text-[#ff4d6a]'}>
                {cookieResult.hasSapisid ? '✓' : '✗'} SAPISID/3PAPISID
              </span>
              <span className={cookieResult.hasSid ? 'text-[#2ee6a8]' : 'text-[#ff4d6a]'}>
                {cookieResult.hasSid ? '✓' : '✗'} SID/3PSID
              </span>
              <span className={cookieResult.hasLoginInfo ? 'text-[#2ee6a8]' : 'text-amber-300'}>
                {cookieResult.hasLoginInfo ? '✓' : '!'} LOGIN_INFO
              </span>
            </div>

            {!cookieResult.hasExactDesktopSapisid && (
              <div className="p-3 rounded-xl bg-amber-950/35 border border-amber-500/40 text-xs text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
                <span>
                  Este archivo parece venir de <code className="font-mono">m.youtube.com</code> (no incluye <code className="font-mono">SAPISID</code> ni <code className="font-mono">SID</code>).
                  El bot intentará usarlo, pero es mucho más fiable exportar desde <strong className="text-white">www.youtube.com</strong> en escritorio (o activar vista de escritorio en el navegador).
                </span>
              </div>
            )}

            <div className="rounded-2xl bg-slate-950/85 border border-slate-800 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-white">
                  Opción 1 (recomendada para Altare): <code className="font-mono text-[#2ee6a8]">YT_COOKIES_B64</code>
                </span>
                <button
                  type="button"
                  onClick={() => copySnippet('yt_b64', cookieResult.b64Line)}
                  className="text-[11px] font-mono text-[#dceaff] hover:text-white flex items-center gap-1 cursor-pointer shrink-0"
                >
                  {copiedKey === 'yt_b64' ? (
                    <Check className="w-3 h-3 text-[#2ee6a8]" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedKey === 'yt_b64' ? 'Copiado' : 'Copiar .env'}</span>
                </button>
              </div>
              <div className="text-[10px] font-mono text-slate-400 break-all line-clamp-2 select-all">
                {cookieResult.b64Line}
              </div>
            </div>

            <div className="rounded-2xl bg-slate-950/85 border border-slate-800 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-white">
                  Opción 2 (alternativa): <code className="font-mono text-[#dceaff]">YT_COOKIES</code>
                </span>
                <button
                  type="button"
                  onClick={() => copySnippet('yt_hdr', cookieResult.headerLine)}
                  className="text-[11px] font-mono text-[#dceaff] hover:text-white flex items-center gap-1 cursor-pointer shrink-0"
                >
                  {copiedKey === 'yt_hdr' ? (
                    <Check className="w-3 h-3 text-[#2ee6a8]" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedKey === 'yt_hdr' ? 'Copiado' : 'Copiar .env'}</span>
                </button>
              </div>
              <div className="text-[10px] font-mono text-slate-400 break-all line-clamp-2 select-all">
                {cookieResult.headerLine}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
