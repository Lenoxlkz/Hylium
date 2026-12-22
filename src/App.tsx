import React, { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react';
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
import {
  DEFAULT_GLASS,
  type BackgroundFormat,
  type GlassAppearance,
} from './components/WallpaperModal';
import { ExpandingTabBar } from './components/ui/ExpandingTabBar';
import { ThemeRevealButton } from './components/ui/TactileSwitches';
import { PairingTab } from './components/PairingTab';
import { CommandsTab } from './components/CommandsTab';
import { LogsTab } from './components/LogsTab';
import { SettingsTab } from './components/SettingsTab';

const TutorialModal = lazy(() =>
  import('./components/TutorialModal').then((m) => ({ default: m.TutorialModal }))
);
const WallpaperModal = lazy(() =>
  import('./components/WallpaperModal').then((m) => ({ default: m.WallpaperModal }))
);
const FullscreenViewer = lazy(() =>
  import('./components/gestures/FullscreenViewer').then((m) => ({ default: m.FullscreenViewer }))
);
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
  groupFilterMode: 'all_except_blocked',
  allowedGroups: [],
  blockedGroups: [],
  autoReconnect: true,
  maxLogs: 300,
  publicTunnelUrl: '',
};

const CROSSFADE_MS = 380;

function readInitialGlass(): GlassAppearance {
  try {
    const raw = localStorage.getItem('hylium_glass_appearance');
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        glassBlur: Number.isFinite(parsed.glassBlur) ? parsed.glassBlur : DEFAULT_GLASS.glassBlur,
        glassOpacity: Number.isFinite(parsed.glassOpacity)
          ? parsed.glassOpacity
          : DEFAULT_GLASS.glassOpacity,
        bgBlur: Number.isFinite(parsed.bgBlur) ? parsed.bgBlur : DEFAULT_GLASS.bgBlur,
        bgDim: Number.isFinite(parsed.bgDim) ? parsed.bgDim : DEFAULT_GLASS.bgDim,
      };
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_GLASS;
}

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('vincular');
  const [exitingTab, setExitingTab] = useState<ActiveTab | null>(null);
  const [enteringPhase, setEnteringPhase] = useState<boolean>(false);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const phoneInputRef = useRef<HTMLInputElement>(null);

  // Theme (dark / light) with View Transitions radial reveal
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    return localStorage.getItem('hylium_theme') === 'light' ? 'light' : 'dark';
  });

  // Live blur & opacity customization
  const [glass, setGlass] = useState<GlassAppearance>(readInitialGlass);

  // Core bot ecosystem state
  const [botStatus, setBotStatus] = useState<BotPublicStatus | null>(null);
  const [commands, setCommands] = useState<BotCommandRecord[]>([]);
  const [logs, setLogs] = useState<BotLogRecord[]>([]);
  const [settings, setSettings] = useState<BotSettings>(DEFAULT_SETTINGS);

  // Modals & Fullscreen viewer
  const [isTutorialOpen, setIsTutorialOpen] = useState(false);
  const [isWallpaperModalOpen, setIsWallpaperModalOpen] = useState(false);
  const [isWallpaperViewerOpen, setIsWallpaperViewerOpen] = useState(false);

  // Background Wallpaper state
  const [rawBgUrl, setRawBgUrl] = useState<string>(() => {
    return localStorage.getItem('wa_pairing_bg_raw') || '';
  });
  const [resolvedBgUrl, setResolvedBgUrl] = useState<string>(() => {
    return localStorage.getItem('wa_pairing_bg_resolved') || '';
  });
  const [bgFormat, setBgFormat] = useState<BackgroundFormat>('9:16');

  // Sync theme attribute on <html>
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('hylium_theme', theme);
  }, [theme]);

  // Sync glass blur & opacity CSS variables on :root
  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty('--glass-blur', `${glass.glassBlur}px`);
    root.setProperty('--glass-opacity', `${glass.glassOpacity / 100}`);
    root.setProperty('--bg-blur', `${glass.bgBlur}px`);
    root.setProperty('--bg-dim', `${glass.bgDim / 100}`);
    localStorage.setItem('hylium_glass_appearance', JSON.stringify(glass));
  }, [glass]);

  // True simultaneous crossfade (50% midpoint both visible)
  const switchTab = useCallback(
    (next: ActiveTab) => {
      if (next === activeTab) return;
      if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);

      setExitingTab(activeTab);
      setActiveTab(next);
      setEnteringPhase(false);

      requestAnimationFrame(() => {
        requestAnimationFrame(() => setEnteringPhase(true));
      });

      fadeTimerRef.current = setTimeout(() => {
        setExitingTab(null);
      }, CROSSFADE_MS);
    },
    [activeTab]
  );

  useEffect(() => {
    return () => {
      if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);
    };
  }, []);

  // Re-resolve pin.it wallpaper on reload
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
    Promise.allSettled([
      fetch('/api/bot/status', { cache: 'no-store' }).then((r) => r.json()),
      fetch('/api/commands', { cache: 'no-store' }).then((r) => r.json()),
      fetch('/api/logs?limit=200', { cache: 'no-store' }).then((r) => r.json()),
      fetch('/api/settings', { cache: 'no-store' }).then((r) => r.json()),
    ]).then(([statusRes, cmdRes, logsRes, settingsRes]) => {
      if (statusRes.status === 'fulfilled' && statusRes.value?.bot) setBotStatus(statusRes.value.bot);
      if (cmdRes.status === 'fulfilled' && cmdRes.value?.commands) setCommands(cmdRes.value.commands);
      if (logsRes.status === 'fulfilled' && logsRes.value?.logs) setLogs(logsRes.value.logs);
      if (settingsRes.status === 'fulfilled' && settingsRes.value?.settings) {
        setSettings(settingsRes.value.settings);
      }
    });
  }, []);

  useEffect(() => {
    const eventSource = new EventSource('/api/bot/stream');
    let cmdRefreshTimer: ReturnType<typeof setTimeout> | null = null;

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
          if (cmdRefreshTimer) clearTimeout(cmdRefreshTimer);
          cmdRefreshTimer = setTimeout(() => {
            fetchCommands();
          }, 350);
        }
      } catch {
        // Ignore parse error
      }
    });

    return () => {
      if (cmdRefreshTimer) clearTimeout(cmdRefreshTimer);
      eventSource.close();
    };
  }, [fetchCommands]);

  const navTabs: Array<{
    id: ActiveTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'vincular', label: 'Vincular', icon: Smartphone },
    { id: 'comandos', label: 'Comandos', icon: Terminal },
    { id: 'logs', label: 'Logs', icon: ScrollText },
    { id: 'ajustes', label: 'Ajustes', icon: Settings },
  ];

  const renderTabPanel = (tab: ActiveTab) => {
    if (tab === 'vincular') {
      return (
        <PairingTab
          botStatus={botStatus}
          onStatusUpdate={setBotStatus}
          onOpenTutorial={() => setIsTutorialOpen(true)}
          onNavigateCommands={() => switchTab('comandos')}
          phoneInputRef={phoneInputRef}
        />
      );
    }
    if (tab === 'comandos') {
      return (
        <CommandsTab
          commands={commands}
          prefix={settings.prefix}
          onCommandsChange={setCommands}
        />
      );
    }
    if (tab === 'logs') {
      return (
        <LogsTab
          logs={logs}
          onRefresh={fetchLogs}
          onLogsCleared={setLogs}
        />
      );
    }
    return (
      <SettingsTab
        settings={settings}
        botStatus={botStatus}
        onSettingsSaved={(next) => {
          setSettings(next);
          fetchCommands();
        }}
      />
    );
  };

  return (
    <div className="relative min-h-screen w-full max-w-full text-[var(--ink)] flex flex-col justify-between selection:bg-[#2ee6a8] selection:text-[#06090e] font-sans antialiased overflow-x-clip pb-20 lg:pb-0">
      {/* Custom Background Wallpaper with live Blur & Dim controls */}
      {resolvedBgUrl && (
        <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden flex items-center justify-center">
          <img
            src={resolvedBgUrl}
            alt="Wallpaper 9:16"
            className="w-full h-full object-cover sm:object-contain object-center max-w-[680px] transition-[filter,opacity] duration-200"
            style={{
              filter: glass.bgBlur > 0 ? `blur(${glass.bgBlur}px)` : undefined,
              transform: glass.bgBlur > 0 ? 'scale(1.04)' : undefined,
            }}
          />
          <div
            className="absolute inset-0 pointer-events-none transition-colors duration-200"
            style={{
              backgroundColor:
                theme === 'light'
                  ? `rgba(241, 245, 249, ${glass.bgDim / 100})`
                  : `rgba(0, 0, 0, ${glass.bgDim / 100})`,
            }}
          />
        </div>
      )}

      {/* Clean Unified Header */}
      <header className="glass-header border-b sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          {/* Left: Brand */}
          <div className="flex items-center gap-2.5 min-w-0 shrink-0">
            <HyliumLogo size={34} className="shrink-0" />
            <div className="min-w-0">
              <span className="font-semibold text-white tracking-tight text-sm sm:text-[15px] block leading-tight truncate">
                {settings.botName || 'Hylium Bot'}
              </span>
              <span className="hidden sm:block text-[11px] text-slate-400 leading-tight truncate">
                Asistente para WhatsApp
              </span>
            </div>
          </div>

          {/* Center (Desktop): Expanding Label Tab Bar */}
          <div className="hidden lg:flex items-center justify-center">
            <ExpandingTabBar items={navTabs} activeId={activeTab} onChange={switchTab} />
          </div>

          {/* Right: Unified Server Capsule + Balanced Utility Buttons */}
          <div className="flex items-center gap-2 shrink-0">
            <GatewayStatusBar botStatus={botStatus} />

            <div className="hidden sm:block h-5 w-px bg-slate-700/60" aria-hidden="true" />

            <div className="inline-flex items-center gap-1 p-1 rounded-full glass-panel border">
              <ThemeRevealButton theme={theme} onToggle={setTheme} />

              {resolvedBgUrl && (
                <button
                  type="button"
                  onClick={() => setIsWallpaperViewerOpen(true)}
                  className="h-8 w-8 rounded-full flex items-center justify-center text-slate-300 hover:text-white hover:bg-slate-800/60 transition cursor-pointer shrink-0"
                  title="Ver fondo a pantalla completa"
                  aria-label="Ver fondo a pantalla completa"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                </button>
              )}

              <button
                type="button"
                onClick={() => setIsWallpaperModalOpen(true)}
                className="h-8 inline-flex items-center gap-1.5 px-2.5 rounded-full text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800/60 transition cursor-pointer whitespace-nowrap shrink-0"
                title="Fondo y desenfoque"
                aria-label="Configurar fondo y desenfoque"
              >
                <ImageIcon className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden md:inline">Fondo</span>
              </button>

              <button
                type="button"
                onClick={() => setIsTutorialOpen(true)}
                className="h-8 inline-flex items-center gap-1.5 px-2.5 rounded-full text-xs font-semibold text-[#dceaff] hover:bg-slate-800/60 transition cursor-pointer whitespace-nowrap shrink-0"
                title="Guía de vinculación"
                aria-label="Abrir guía de vinculación"
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden md:inline">Guía</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content Workspace with GPU-accelerated Simultaneous Crossfade */}
      <main className="relative z-10 flex-1 flex items-center justify-center w-full max-w-full min-w-0 p-4 sm:p-6 my-auto overflow-x-clip">
        <div className="w-full max-w-full min-w-0 grid grid-cols-[minmax(0,1fr)]">
          {exitingTab && exitingTab !== activeTab && (
            <div
              key={`exit-${exitingTab}`}
              className="col-start-1 row-start-1 w-full max-w-full min-w-0 pointer-events-none will-change-[opacity,transform]"
              style={{
                opacity: enteringPhase ? 0 : 1,
                transform: enteringPhase ? 'translate3d(0, -6px, 0)' : 'translate3d(0, 0, 0)',
                transition: `opacity ${CROSSFADE_MS}ms cubic-bezier(0.22, 1, 0.36, 1), transform ${CROSSFADE_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`,
              }}
            >
              {renderTabPanel(exitingTab)}
            </div>
          )}

          <div
            key={`active-${activeTab}`}
            className="col-start-1 row-start-1 w-full max-w-full min-w-0 will-change-[opacity,transform]"
            style={{
              opacity: exitingTab && !enteringPhase ? 0 : 1,
              transform: exitingTab && !enteringPhase ? 'translate3d(0, 6px, 0)' : 'translate3d(0, 0, 0)',
              transition: `opacity ${CROSSFADE_MS}ms cubic-bezier(0.22, 1, 0.36, 1), transform ${CROSSFADE_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`,
            }}
          >
            {renderTabPanel(activeTab)}
          </div>
        </div>
      </main>

      {/* Footer (desktop & tablet) */}
      <footer className="hidden lg:block relative z-10 glass-header border-t py-3 px-4 text-xs text-slate-400">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[11px]">
            <span className="text-slate-200 font-medium">Hylium Bot</span>
            <span aria-hidden="true">·</span>
            <span>Automatización y descargas en WhatsApp</span>
          </div>
          <div className="text-[11px] font-mono">
            Prefijo: <span className="text-[#2ee6a8] font-bold">{settings.prefix}</span>
          </div>
        </div>
      </footer>

      {/* Mobile Floating Dock Tab Bar (Label Expand Effect) */}
      <div className="lg:hidden fixed bottom-3 inset-x-0 z-40 flex justify-center px-4 pointer-events-none">
        <ExpandingTabBar
          items={navTabs}
          activeId={activeTab}
          onChange={switchTab}
          className="pointer-events-auto shadow-[0_14px_38px_rgba(0,0,0,0.45)]"
        />
      </div>

      <Suspense fallback={null}>
        {isTutorialOpen && (
          <TutorialModal
            isOpen={isTutorialOpen}
            onClose={() => setIsTutorialOpen(false)}
            onStartPairing={() => {
              setIsTutorialOpen(false);
              switchTab('vincular');
              setTimeout(() => {
                phoneInputRef.current?.focus();
              }, 80);
            }}
          />
        )}

        {isWallpaperModalOpen && (
          <WallpaperModal
            isOpen={isWallpaperModalOpen}
            onClose={() => setIsWallpaperModalOpen(false)}
            rawBgUrl={rawBgUrl}
            currentBgUrl={resolvedBgUrl}
            currentFormat={bgFormat}
            appearance={glass}
            onAppearanceChange={setGlass}
            onSaveBg={handleSaveBg}
            onRemoveBg={handleRemoveBg}
          />
        )}

        {isWallpaperViewerOpen && (
          <FullscreenViewer
            isOpen={isWallpaperViewerOpen}
            onClose={() => setIsWallpaperViewerOpen(false)}
            imageUrl={resolvedBgUrl}
            alt="Vista completa del fondo"
            caption="Arrastra hacia abajo más de 120 px para cerrar"
          />
        )}
      </Suspense>
    </div>
  );
}

export default App;
