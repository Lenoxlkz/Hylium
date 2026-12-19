import React, { useState, useEffect } from 'react';
import {
  Save,
  Check,
  Database,
  Server,
  Copy,
  AlertTriangle,
  Globe,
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
  const [autoReconnect, setAutoReconnect] = useState(settings.autoReconnect);
  const [maxLogs, setMaxLogs] = useState(settings.maxLogs);
  const [publicTunnelUrl, setPublicTunnelUrl] = useState(settings.publicTunnelUrl);

  const [saving, setSaving] = useState(false);
  const [savedBanner, setSavedBanner] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setBotName(settings.botName);
    setPrefix(settings.prefix);
    setReplySelf(settings.replySelf);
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
    </div>
  );
};
