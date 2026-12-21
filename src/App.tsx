import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Smartphone,
  Terminal,
  ScrollText,
  Settings,
  Sparkles,
  Image as ImageIcon,
  Maximize2,
} from 'lucide-react';
import { GatewayStatusBar } from './components/GatewayStatusBar';
import { HyliumLogo } from './components/HyliumLogo';
import { TutorialModal } from './components/TutorialModal';
import { WallpaperModal, BackgroundFormat } from './components/WallpaperModal';
import { FullscreenViewer } from './components/gestures/FullscreenViewer';
import { PairingTab } from './components/PairingTab';
import { CommandsTab } from './components/CommandsTab';
import { LogsTab } from './components/LogsTab';
import { SettingsTab } from './components/SettingsTab';
import type {
  ActiveTab,
  BotCommandRecord,
  BotLogRecord,
  BotPublicStatus,
  BotSettings,
} from './types/bot';

const DEFAULT_SETTINGS: BotSettings = {
  botName: 'Hylium Bot',
  prefix: '!',
  replySelf: true,
  replyOthers: true,
  replyInGroups: true,
  replyInPrivate: true,
  autoReconnect: true,
  maxLogs: 300,
  publicTunnelUrl: '',
};

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('vincular');
  const phoneInputRef = useRef<HTMLInputElement>(null);

  // Core bot ecosystem state
  const [botStatus, setBotStatus] = useState<BotPublicStatus | null>(null);
  const [commands, setCommands] = useState<BotCommandRecord[]>([]);
  const [logs, setLogs] = useState<BotLogRecord[]>([]);
  const [settings, setSettings] = useState<BotSettings>(DEFAULT_SETTINGS);

  // Modals & Fullscreen viewer
  const [isTutorialOpen, setIsTutorialOpen] = useState(false);
  const [isWallpaperModalOpen, setIsWallpaperModalOpen] = useState(false);
  const [isWallpaperViewerOpen, setIsWallpaperViewerOpen] = useState(false);

  // Background Wallpaper state: clean void by default unless set by user
  const [rawBgUrl, setRawBgUrl] = useState<string>(() => {
    return localStorage.getItem('wa_pairing_bg_raw') || '';
  });
  const [resolvedBgUrl, setResolvedBgUrl] = useState<string>(() => {
    return localStorage.getItem('wa_pairing_bg_resolved') || '';
  });
  const [bgFormat, setBgFormat] = useState<BackgroundFormat>('9:16');

  // Re-resolve pin.it wallpaper on reload to keep fresh CDN URL
  useEffect(() => {
    if (rawBgUrl && (rawBgUrl.includes('pin.it') || rawBgUrl.includes('pinterest.'))) {
      fetch(`/api/wallpaper/resolve?url=${encodeURIComponent(rawBgUrl)}`)
        .then((res) => res.json())
        .then((data) => {
          if (data.success && data.imageUrl) {
            setResolvedBgUrl(data.imageUrl);
            localStorage.setItem('wa_pairing_bg_resolved', data.imageUrl);
          }
        })
        .catch(() => {});
    }
  }, [rawBgUrl]);

  const handleSaveBg = (rawUrl: string, resolvedUrl: string, format: BackgroundFormat) => {
    setRawBgUrl(rawUrl);
    setResolvedBgUrl(resolvedUrl);
    setBgFormat(format);
    localStorage.setItem('wa_pairing_bg_raw', rawUrl);
    localStorage.setItem('wa_pairing_bg_resolved', resolvedUrl);
    localStorage.setItem('wa_pairing_bg_format', format);
  };

  const handleRemoveBg = () => {
    setRawBgUrl('');
    setResolvedBgUrl('');
    localStorage.removeItem('wa_pairing_bg_raw');
    localStorage.removeItem('wa_pairing_bg_resolved');
    localStorage.removeItem('wa_pairing_bg_format');
  };

  // Load initial state from SQLite APIs
  const fetchLogs = useCallback(async () => {
    try {
      const res = await fetch('/api/logs?limit=200', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && data.logs) setLogs(data.logs);
    } catch {
      // Ignore transient error
    }
  }, []);

  const fetchCommands = useCallback(async () => {
    try {
      const res = await fetch('/api/commands', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && data.commands) setCommands(data.commands);
    } catch {
      // Ignore transient error
    }
  }, []);

  useEffect(() => {
    Promise.all([
      fetch('/api/bot/status', { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
      fetch('/api/commands', { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
      fetch('/api/logs?limit=200', { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
      fetch('/api/settings', { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
    ]).then(([statusData, cmdData, logsData, settingsData]) => {
      if (statusData?.bot) setBotStatus(statusData.bot);
      if (cmdData?.commands) setCommands(cmdData.commands);
      if (logsData?.logs) setLogs(logsData.logs);
      if (settingsData?.settings) setSettings(settingsData.settings);
    });
  }, []);

  // Unified real-time SSE stream for bot status & SQLite log events
  useEffect(() => {
    const eventSource = new EventSource('/api/bot/stream');

    eventSource.addEventListener('status', (event) => {
      try {
        const nextStatus: BotPublicStatus = JSON.parse((event as MessageEvent).data);
        setBotStatus(nextStatus);
      } catch {
        // Ignore parse error
      }
    });

    eventSource.addEventListener('log', (event) => {
      try {
        const entry: BotLogRecord = JSON.parse((event as MessageEvent).data);
        setLogs((prev) => {
          if (prev.some((existing) => existing.id === entry.id)) return prev;
          return [entry, ...prev].slice(0, 500);
        });
        if (entry.level === 'command') {
          fetchCommands();
        }
      } catch {
        // Ignore parse error
      }
    });

    return () => {
      eventSource.close();
    };
  }, [fetchCommands]);

  const navTabs: Array<{ id: ActiveTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'vincular', label: 'Vincular', icon: Smartphone },
    { id: 'comandos', label: 'Comandos', icon: Terminal },
    { id: 'logs', label: 'Logs', icon: ScrollText },
    { id: 'ajustes', label: 'Ajustes', icon: Settings },
  ];

  return (
    <div className="relative min-h-screen bg-[#06090e] text-[#e2e8f0] flex flex-col justify-between selection:bg-[#2ee6a8] selection:text-[#06090e] font-sans antialiased overflow-x-hidden">
      {/* Optional Custom Background Image with 9:16 Vertical Format in Original Crisp Quality */}
      {resolvedBgUrl && (
        <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden flex items-center justify-center bg-[#06090e]">
          <div className="relative w-full h-full flex items-center justify-center">
            <img
              src={resolvedBgUrl}
              alt="Wallpaper 9:16"
              className="w-full h-full object-cover sm:object-contain object-center max-w-[650px] transition-opacity duration-500"
              style={{ imageRendering: 'auto' }}
            />
          </div>
          <div className="absolute inset-0 bg-black/30 pointer-events-none" />
        </div>
      )}

      {/* Top Navigation Bar */}
      <header className="border-b border-slate-800/80 bg-[#06090e]/85 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex flex-col lg:flex-row items-center justify-between gap-2.5">
          {/* Zone 1: Brand + Mobile Utilities */}
          <div className="flex items-center justify-between w-full lg:w-auto gap-3">
            <div className="flex items-center gap-2.5 shrink-0">
              <HyliumLogo size={36} className="shrink-0 drop-shadow-[0_0_14px_rgba(46,230,168,0.18)]" />
              <div className="whitespace-nowrap">
                <span className="font-semibold text-white tracking-tight text-[15px] block leading-tight">
                  {settings.botName || 'Hylium Bot'}
                </span>
                <span className="text-[11px] text-slate-400 block leading-tight">
                  Asistente y descargas para WhatsApp
                </span>
              </div>
            </div>

            <div className="flex lg:hidden items-center gap-2">
              <GatewayStatusBar botStatus={botStatus} />
              {resolvedBgUrl && (
                <button
                  type="button"
                  onClick={() => setIsWallpaperViewerOpen(true)}
                  className="p-2 text-slate-300 hover:text-white rounded-lg bg-slate-900 border border-slate-800 transition cursor-pointer"
                  title="Ver fondo a pantalla completa"
                  aria-label="Ver fondo a pantalla completa"
                >
                  <Maximize2 className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsWallpaperModalOpen(true)}
                className="p-2 text-slate-300 hover:text-white rounded-lg bg-slate-900 border border-slate-800 transition cursor-pointer"
                title="Cambiar fondo 9:16"
                aria-label="Cambiar fondo 9:16"
              >
                <ImageIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setIsTutorialOpen(true)}
                className="p-2 text-[#dceaff] rounded-lg bg-[#0b111a] border border-[#dceaff]/30 transition cursor-pointer"
                title="Tutorial de uso"
                aria-label="Tutorial de uso"
              >
                <Sparkles className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Zone 2: Horizontal Navigation Tabs */}
          <nav
            aria-label="Navegación principal"
            className="flex items-center gap-1 p-1 rounded-xl bg-slate-950/85 border border-slate-800/90 w-full lg:w-auto overflow-x-auto"
          >
            {navTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex-1 lg:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition cursor-pointer ${
                    isActive
                      ? 'bg-[#2ee6a8]/15 text-[#2ee6a8] border border-[#2ee6a8]/30 font-semibold'
                      : 'text-slate-400 hover:text-white border border-transparent'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Desktop Status + Wallpaper + Tutorial */}
          <div className="hidden lg:flex items-center gap-2 shrink-0">
            <GatewayStatusBar botStatus={botStatus} />

            {resolvedBgUrl && (
              <button
                type="button"
                onClick={() => setIsWallpaperViewerOpen(true)}
                className="p-1.5 rounded-lg border border-slate-800 bg-slate-900/80 hover:bg-slate-800 text-slate-300 hover:text-white transition shrink-0 cursor-pointer"
                title="Ver fondo a pantalla completa"
                aria-label="Ver fondo a pantalla completa"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsWallpaperModalOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-800 bg-slate-900/80 hover:bg-slate-800 text-slate-300 hover:text-white transition whitespace-nowrap shrink-0 cursor-pointer"
              title="Personalizar fondo 9:16"
            >
              <ImageIcon className="w-3.5 h-3.5 text-slate-400" />
              <span>{resolvedBgUrl ? `Fondo (${bgFormat})` : 'Fondo'}</span>
            </button>

            <button
              type="button"
              onClick={() => setIsTutorialOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-[#dceaff]/30 bg-[#0b111a] hover:bg-slate-900 text-[#dceaff] transition whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#dceaff]" />
              <span>Guía</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Workspace */}
      <main className="relative z-10 flex-1 flex items-center justify-center p-4 sm:p-6 my-auto">
        <div className="w-full">
          {activeTab === 'vincular' && (
            <PairingTab
              botStatus={botStatus}
              onStatusUpdate={setBotStatus}
              onOpenTutorial={() => setIsTutorialOpen(true)}
              onNavigateCommands={() => setActiveTab('comandos')}
              phoneInputRef={phoneInputRef}
            />
          )}

          {activeTab === 'comandos' && (
            <CommandsTab
              commands={commands}
              prefix={settings.prefix}
              onCommandsChange={setCommands}
            />
          )}

          {activeTab === 'logs' && (
            <LogsTab
              logs={logs}
              onRefresh={fetchLogs}
              onLogsCleared={setLogs}
            />
          )}

          {activeTab === 'ajustes' && (
            <SettingsTab
              settings={settings}
              botStatus={botStatus}
              onSettingsSaved={(next) => {
                setSettings(next);
                fetchCommands();
              }}
            />
          )}
        </div>
      </main>

      {/* Footer */}
      <footer className="relative z-10 border-t border-slate-800/80 py-3.5 px-4 text-center text-xs text-slate-500 bg-[#06090e]/70 backdrop-blur-sm">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[11px] flex-wrap justify-center">
            <span className="text-slate-300 font-medium">Hylium Bot</span>
            <span aria-hidden="true">·</span>
            <span className="text-slate-400">Automatización y descargas en WhatsApp</span>
          </div>
          <div className="text-[11px] font-mono text-slate-400">
            Prefijo activo: <span className="text-[#2ee6a8] font-bold">{settings.prefix}</span>
          </div>
        </div>
      </footer>

      <TutorialModal
        isOpen={isTutorialOpen}
        onClose={() => setIsTutorialOpen(false)}
        onStartPairing={() => {
          setIsTutorialOpen(false);
          setActiveTab('vincular');
          setTimeout(() => {
            phoneInputRef.current?.focus();
          }, 50);
        }}
      />

      <WallpaperModal
        isOpen={isWallpaperModalOpen}
        onClose={() => setIsWallpaperModalOpen(false)}
        rawBgUrl={rawBgUrl}
        currentBgUrl={resolvedBgUrl}
        currentFormat={bgFormat}
        onSaveBg={handleSaveBg}
        onRemoveBg={handleRemoveBg}
      />

      <FullscreenViewer
        isOpen={isWallpaperViewerOpen}
        onClose={() => setIsWallpaperViewerOpen(false)}
        imageUrl={resolvedBgUrl}
        alt="Vista completa del fondo"
        caption="Arrastra hacia abajo para cerrar la vista completa"
      />
    </div>
  );
}

export default App;
