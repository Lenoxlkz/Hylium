import React, { useState, useMemo } from 'react';
import {
  Plus,
  Search,
  Play,
  Pencil,
  Trash2,
  X,
  Check,
  Cpu,
  User,
  Wrench,
  Shield,
  Layers,
  Video,
  AlertTriangle,
  Music2,
  Camera,
  Share2,
  PlaySquare,
  Globe,
  Pin,
  Disc3,
  Folder,
  FolderOpen,
  ChevronDown,
} from 'lucide-react';
import type { BotCommandCategory, BotCommandRecord } from '../types/bot';
import { BottomSheet } from './gestures/BottomSheet';
import { SwipeToDeleteRow } from './gestures/SwipeToDeleteRow';
import { UndoToast } from './gestures/UndoToast';
import { Coverflow, type CoverflowItem } from './gestures/Coverflow';
import { MomentumSlider } from './gestures/MomentumSlider';
import { RippleSurface } from './ui/RippleButton';
import { StretchyKnobSwitch } from './ui/TactileSwitches';

interface CommandsTabProps {
  commands: BotCommandRecord[];
  prefix: '!' | '/';
  onCommandsChange: (next: BotCommandRecord[]) => void;
}

const TEMPLATE_VARIABLES = [
  { token: '{nombre}', label: 'Nombre' },
  { token: '{latencia}', label: 'Latencia ms' },
  { token: '{hora}', label: 'Hora' },
  { token: '{uptime}', label: 'Uptime' },
  { token: '{ram}', label: 'RAM Node' },
  { token: '{entorno}', label: 'Entorno' },
  { token: '{args}', label: 'Argumentos' },
  { token: '{lista_comandos}', label: 'Lista comandos' },
];

interface ThemeMeta {
  id: BotCommandCategory;
  code: string;
  label: string;
  description: string;
  Icon: React.ComponentType<{ className?: string }>;
}

const COMMAND_THEMES: ThemeMeta[] = [
  {
    id: 'perfil',
    code: '1.1',
    label: 'Perfil',
    description: 'Identidad, saludos de bienvenida y datos del usuario',
    Icon: User,
  },
  {
    id: 'bot',
    code: '1.2',
    label: 'Bot',
    description: 'Latencia, monitoreo del servidor, uptime y ayuda',
    Icon: Cpu,
  },
  {
    id: 'descargas',
    code: '1.3',
    label: 'Descargas',
    description: 'YouTube, TikTok, X, Instagram, Facebook, Spotify y Pinterest en video/carrusel nativo WhatsApp y audio como Nota de Voz (PTT)',
    Icon: Video,
  },
  {
    id: 'utilidades',
    code: '1.4',
    label: 'Utilidades',
    description: 'Consultas rápidas, menús y herramientas de apoyo',
    Icon: Wrench,
  },
  {
    id: 'moderacion',
    code: '1.5',
    label: 'Moderación',
    description: 'Permisos on/off del bot (otros, grupos, privados), reglas y control',
    Icon: Shield,
  },
  {
    id: 'general',
    code: '1.6',
    label: 'General',
    description: 'Comandos varios sin categoría específica',
    Icon: Layers,
  },
];

export const CommandsTab: React.FC<CommandsTabProps> = React.memo(({
  commands,
  prefix,
  onCommandsChange,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTheme, setSelectedTheme] = useState<'all' | BotCommandCategory>('all');
  const [testInput, setTestInput] = useState(`${prefix}ping`);
  const [testLoading, setTestLoading] = useState(false);
  const [testResult, setTestResult] = useState<{
    matched: boolean;
    command: string | null;
    output: string;
    latencyMs: number;
  } | null>(null);

  // Editor modal state
  const [editingCommand, setEditingCommand] = useState<Partial<BotCommandRecord> | null>(null);
  const [formTrigger, setFormTrigger] = useState('');
  const [formCategory, setFormCategory] = useState<BotCommandCategory>('utilidades');
  const [formDescription, setFormDescription] = useState('');
  const [formResponse, setFormResponse] = useState('');
  const [formMatchMode, setFormMatchMode] = useState<'exact' | 'prefix'>('exact');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [platformIndex, setPlatformIndex] = useState(3);
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({
    perfil: true,
    bot: true,
    descargas: true,
    utilidades: true,
    moderacion: true,
    general: true,
  });
  const [sharedFlight, setSharedFlight] = useState<{
    text: string;
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    phase: 'start' | 'fly' | 'done';
  } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{
    cmd: BotCommandRecord;
    timerId: ReturnType<typeof setTimeout>;
  } | null>(null);

  const toggleFolder = (id: string) => {
    setOpenFolders((prev) => ({ ...prev, [id]: prev[id] === false ? true : false }));
  };

  const visibleCommands = useMemo(() => {
    if (!pendingDelete) return commands;
    return commands.filter((c) => c.id !== pendingDelete.cmd.id);
  }, [commands, pendingDelete]);

  const downloadPlatforms: CoverflowItem[] = useMemo(() => {
    const findCmd = (trigger: string) =>
      visibleCommands.find((c) => c.trigger.toLowerCase() === trigger);

    return [
      {
        id: 'yt',
        title: 'YouTube',
        subtitle: 'Video, audio y búsqueda',
        meta: `${prefix}${findCmd('yt')?.trigger || 'yt'} · ${prefix}play`,
        accent: '#ff4d6a',
        icon: <PlaySquare className="w-4 h-4" />,
      },
      {
        id: 'tt',
        title: 'TikTok',
        subtitle: 'Sin marca y audio MP3',
        meta: `${prefix}${findCmd('tt')?.trigger || 'tt'} · ${prefix}tta`,
        accent: '#dceaff',
        icon: <Music2 className="w-4 h-4" />,
      },
      {
        id: 'x',
        title: 'X / Twitter',
        subtitle: 'Video y pista de audio',
        meta: `${prefix}${findCmd('x')?.trigger || 'x'} · ${prefix}xa`,
        accent: '#94a3b8',
        icon: <Share2 className="w-4 h-4" />,
      },
      {
        id: 'ig',
        title: 'Instagram',
        subtitle: 'Reels, carrusel y audio',
        meta: `${prefix}${findCmd('ig')?.trigger || 'ig'} · ${prefix}iga`,
        accent: '#f472b6',
        icon: <Camera className="w-4 h-4" />,
      },
      {
        id: 'fb',
        title: 'Facebook',
        subtitle: 'Fotos, reels y carrusel',
        meta: `${prefix}${findCmd('fb')?.trigger || 'fb'} · ${prefix}fba`,
        accent: '#60a5fa',
        icon: <Globe className="w-4 h-4" />,
      },
      {
        id: 'sp',
        title: 'Spotify',
        subtitle: 'Canciones, álbum y lista',
        meta: `${prefix}${findCmd('sp')?.trigger || 'sp'}`,
        accent: '#2ee6a8',
        icon: <Disc3 className="w-4 h-4" />,
      },
      {
        id: 'pin',
        title: 'Pinterest',
        subtitle: 'Foto, video y búsqueda',
        meta: `${prefix}${findCmd('pin')?.trigger || 'pin'}`,
        accent: '#fb7185',
        icon: <Pin className="w-4 h-4" />,
      },
    ];
  }, [visibleCommands, prefix]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return visibleCommands.filter((c) => {
      if (selectedTheme !== 'all' && c.category !== selectedTheme) {
        return false;
      }
      if (!q) return true;
      return (
        c.trigger.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.response.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q)
      );
    });
  }, [visibleCommands, searchQuery, selectedTheme]);

  const themeCounts = useMemo(() => {
    const counts: Record<BotCommandCategory, number> = {
      perfil: 0,
      bot: 0,
      descargas: 0,
      utilidades: 0,
      moderacion: 0,
      general: 0,
    };
    for (const cmd of visibleCommands) {
      counts[cmd.category] = (counts[cmd.category] || 0) + 1;
    }
    return counts;
  }, [visibleCommands]);

  const groupedSections = useMemo(() => {
    return COMMAND_THEMES.map((theme) => ({
      theme,
      items: filtered.filter((c) => c.category === theme.id),
    })).filter(({ theme, items }) => {
      if (selectedTheme !== 'all') {
        return theme.id === selectedTheme;
      }
      if (searchQuery.trim()) {
        return items.length > 0;
      }
      // In "all" view, always show Perfil, Bot & Descargas + any theme that already has commands
      return (
        theme.id === 'perfil' ||
        theme.id === 'bot' ||
        theme.id === 'descargas' ||
        items.length > 0
      );
    });
  }, [filtered, selectedTheme, searchQuery]);

  const openCreateModal = (defaultCategory?: BotCommandCategory) => {
    const targetCategory =
      defaultCategory || (selectedTheme !== 'all' ? selectedTheme : 'utilidades');
    setEditingCommand({});
    setFormTrigger('');
    setFormCategory(targetCategory);
    setFormDescription('');
    setFormResponse('Hola {nombre}, respuesta desde tu servidor ({latencia} ms).');
    setFormMatchMode('exact');
    setFormError(null);
  };

  const openEditModal = (cmd: BotCommandRecord, sourceEl?: HTMLElement | null) => {
    if (sourceEl && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const rect = sourceEl.getBoundingClientRect();
      const targetX = Math.max(24, window.innerWidth / 2 - 220);
      const targetY = Math.round(window.innerHeight * 0.08 + 26);
      setSharedFlight({
        text: `${prefix}${cmd.trigger}`,
        fromX: rect.left,
        fromY: rect.top,
        toX: targetX,
        toY: targetY,
        phase: 'start',
      });
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setSharedFlight((prev) => (prev ? { ...prev, phase: 'fly' } : null));
        });
      });
      setTimeout(() => {
        setSharedFlight(null);
      }, 620);
    }

    setEditingCommand(cmd);
    setFormTrigger(cmd.trigger);
    setFormCategory(cmd.category || 'general');
    setFormDescription(cmd.description);
    setFormResponse(cmd.response);
    setFormMatchMode(cmd.matchMode);
    setFormError(null);
  };

  const handleSaveCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);

    try {
      const res = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingCommand?.id,
          trigger: formTrigger,
          category: formCategory,
          description: formDescription,
          response: formResponse,
          matchMode: formMatchMode,
          enabled: editingCommand?.enabled !== false,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'No se pudo guardar el comando.');
      }
      if (data.commands) {
        onCommandsChange(data.commands);
      }
      setEditingCommand(null);
    } catch (err: any) {
      setFormError(err.message || 'Error guardando comando en SQLite.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (cmd: BotCommandRecord) => {
    try {
      const res = await fetch(`/api/commands/${cmd.id}/toggle`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !cmd.enabled }),
      });
      const data = await res.json();
      if (res.ok && data.commands) {
        onCommandsChange(data.commands);
      }
    } catch {
      // Ignore transient network error
    }
  };

  const commitDelete = async (id: string) => {
    try {
      const res = await fetch(`/api/commands/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (res.ok && data.commands) {
        onCommandsChange(data.commands);
      }
    } finally {
      setDeletingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    await commitDelete(id);
  };

  const scheduleSwipeDelete = (cmd: BotCommandRecord) => {
    // Flush any previous pending delete immediately before scheduling a new one
    if (pendingDelete) {
      clearTimeout(pendingDelete.timerId);
      void commitDelete(pendingDelete.cmd.id);
    }
    const timerId = setTimeout(() => {
      setPendingDelete(null);
      void commitDelete(cmd.id);
    }, 5000);
    setPendingDelete({ cmd, timerId });
  };

  const handleUndoDelete = () => {
    if (!pendingDelete) return;
    clearTimeout(pendingDelete.timerId);
    setPendingDelete(null);
  };

  const handleDismissUndo = () => {
    if (!pendingDelete) return;
    clearTimeout(pendingDelete.timerId);
    const id = pendingDelete.cmd.id;
    setPendingDelete(null);
    void commitDelete(id);
  };

  const runCommandTest = async (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) return;
    setTestInput(trimmed);
    setTestLoading(true);
    try {
      const res = await fetch('/api/commands/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: trimmed }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setTestResult({
          matched: Boolean(data.matched),
          command: data.command || null,
          output: data.output || '',
          latencyMs: Number(data.latencyMs || 1),
        });
        const listRes = await fetch('/api/commands');
        const listData = await listRes.json();
        if (listData.commands) onCommandsChange(listData.commands);
      }
    } finally {
      setTestLoading(false);
    }
  };

  const renderCommandRow = (cmd: BotCommandRecord) => {
    const isConfirmingDelete = deletingId === cmd.id;

    return (
      <SwipeToDeleteRow
        key={cmd.id}
        enabled={cmd.type === 'custom'}
        onDelete={() => scheduleSwipeDelete(cmd)}
        deleteLabel="Eliminar"
      >
        <div
          className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-900/40 transition"
        >
        <div
          onClick={(e) => {
            const titleEl = e.currentTarget.querySelector('[data-shared-title]') as HTMLElement | null;
            openEditModal(cmd, titleEl || e.currentTarget);
          }}
          className="min-w-0 flex-1 space-y-1 cursor-pointer"
        >
          <div className="flex items-center gap-2.5 flex-wrap">
            <code data-shared-title className="font-mono text-sm font-semibold text-[#2ee6a8]">
              {prefix}
              {cmd.trigger}
            </code>
            <span className="text-[11px] text-slate-400">
              {cmd.matchMode === 'prefix' ? 'Prefijo inicial' : 'Palabra exacta'}
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="font-mono text-[11px] text-slate-400 tabular-nums">
              {cmd.usageCount} usos
            </span>
            {cmd.type === 'system' && (
              <>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className="text-[11px] text-[#dceaff]/80">Integrado</span>
              </>
            )}
          </div>
          {cmd.description && (
            <p className="text-xs text-slate-300">{cmd.description}</p>
          )}
          <p className="text-[11px] font-mono text-slate-400 truncate w-full min-w-0">
            {cmd.response}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
          <button
            type="button"
            onClick={() => runCommandTest(`${prefix}${cmd.trigger}`)}
            className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-slate-300 hover:text-white bg-slate-900/80 border border-slate-800 hover:border-slate-700 transition flex items-center gap-1 cursor-pointer"
            title={`Probar ${prefix}${cmd.trigger}`}
          >
            <Play className="w-3 h-3 text-[#2ee6a8]" />
            <span>Probar</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              const row = e.currentTarget.closest('[data-cmd-row]') as HTMLElement | null;
              const titleEl = row?.querySelector('[data-shared-title]') as HTMLElement | null;
              openEditModal(cmd, titleEl || e.currentTarget);
            }}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white bg-slate-900/80 border border-slate-800 hover:border-slate-700 transition cursor-pointer"
            title="Editar comando"
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>

          {cmd.type === 'custom' && !isConfirmingDelete && (
            <button
              type="button"
              onClick={() => setDeletingId(cmd.id)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-[#ff4d6a] bg-slate-900/80 border border-slate-800 hover:border-slate-700 transition cursor-pointer"
              title="Eliminar comando"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          {isConfirmingDelete && (
            <div className="flex items-center gap-1 bg-red-950/50 border border-[#ff4d6a]/40 rounded-lg px-2 py-1">
              <button
                type="button"
                onClick={() => handleDelete(cmd.id)}
                className="text-[11px] font-semibold text-[#ff4d6a] hover:underline cursor-pointer"
              >
                Borrar
              </button>
              <span className="text-slate-600">|</span>
              <button
                type="button"
                onClick={() => setDeletingId(null)}
                className="text-[11px] text-slate-300 hover:text-white cursor-pointer"
              >
                No
              </button>
            </div>
          )}

          <StretchyKnobSwitch
            checked={cmd.enabled}
            onChange={() => handleToggle(cmd)}
            label={`${cmd.enabled ? 'Desactivar' : 'Activar'} ${prefix}${cmd.trigger}`}
          />
        </div>
        </div>
      </SwipeToDeleteRow>
    );
  };

  return (
    <div className="w-full max-w-4xl mx-auto min-w-0 space-y-5 overflow-x-clip">
      {/* Top Toolbar + Simulator */}
      <div className="glass-panel border rounded-3xl p-5 sm:p-6 shadow-[0_25px_60px_rgba(0,0,0,0.5)] space-y-5 min-w-0 w-full max-w-full overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
              Comandos por Temas
            </h1>
            <p className="text-xs text-slate-300 mt-0.5">
              Prefijo activo: <code className="font-mono text-[#2ee6a8] font-bold">{prefix}</code> · Clasificados por función en SQLite local.
            </p>
          </div>

          <button
            type="button"
            onClick={() => openCreateModal()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-semibold bg-[#2ee6a8] text-[#06090e] hover:bg-[#2ee6a8]/90 transition shadow-[0_0_16px_rgba(46,230,168,0.2)] cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Nuevo comando</span>
          </button>
        </div>

        {/* Search + Quick Test Bar */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filtrar comandos por palabra, tema o respuesta..."
              className="w-full bg-slate-950/80 border border-slate-800 rounded-xl pl-10 pr-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#dceaff]/50"
            />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              runCommandTest(testInput);
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={testInput}
              onChange={(e) => setTestInput(e.target.value)}
              placeholder={`Probar comando (ej. ${prefix}ayuda)`}
              className="flex-1 bg-slate-950/80 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-[#2ee6a8]"
            />
            <button
              type="submit"
              disabled={testLoading || !testInput.trim()}
              className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-slate-900 border border-slate-700 hover:border-slate-600 text-[#dceaff] hover:text-white transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 text-[#2ee6a8]" />
              <span>{testLoading ? 'Probando...' : 'Probar'}</span>
            </button>
          </form>
        </div>

        {/* 06. Coverflow: Real supported download platforms */}
        <div className="pt-2 border-t border-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-slate-300">Plataformas de descarga</span>
            <span className="font-mono text-slate-500">Toca la tarjeta central para filtrar</span>
          </div>
          <Coverflow
            items={downloadPlatforms}
            activeIndex={platformIndex}
            onActiveChange={setPlatformIndex}
            onSelect={(item) => {
              const queryMap: Record<string, string> = {
                yt: 'youtube',
                tt: 'tiktok',
                x: 'x',
                ig: 'instagram',
                fb: 'facebook',
                sp: 'spotify',
                pin: 'pinterest',
              };
              setSelectedTheme('descargas');
              setSearchQuery(item.id === 'x' ? 'twitter' : queryMap[item.id] || item.title.toLowerCase());
            }}
          />
        </div>

        {/* 08. Momentum Slider: Theme Filter Navigation */}
        <div className="pt-2 border-t border-slate-800/80 w-full max-w-full min-w-0 overflow-hidden">
          <MomentumSlider className="gap-1.5 pb-0.5">
            <button
              type="button"
              onClick={() => setSelectedTheme('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition cursor-pointer ${
                selectedTheme === 'all'
                  ? 'bg-[#2ee6a8]/15 text-[#2ee6a8] border border-[#2ee6a8]/35'
                  : 'text-slate-400 hover:text-white border border-transparent hover:bg-slate-900/60'
              }`}
            >
              Todos <span className="font-mono text-[11px] opacity-80">({visibleCommands.length})</span>
            </button>

            {COMMAND_THEMES.map((theme) => {
              const count = themeCounts[theme.id] || 0;
              const active = selectedTheme === theme.id;
              return (
                <button
                  key={theme.id}
                  type="button"
                  onClick={() => setSelectedTheme(theme.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition flex items-center gap-1.5 cursor-pointer ${
                    active
                      ? 'bg-[#2ee6a8]/15 text-[#2ee6a8] border border-[#2ee6a8]/35'
                      : 'text-slate-400 hover:text-white border border-transparent hover:bg-slate-900/60'
                  }`}
                >
                  <span className="font-mono text-[10px] opacity-75">{theme.code}</span>
                  <span>{theme.label}</span>
                  <span className="font-mono text-[11px] opacity-75">({count})</span>
                </button>
              );
            })}
          </MomentumSlider>
        </div>

        {/* Simulator Result Box */}
        {testResult && (
          <div className="p-4 rounded-2xl bg-slate-950/85 border border-slate-800 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-mono">
              <span className={testResult.matched ? 'text-[#2ee6a8]' : 'text-amber-400'}>
                {testResult.matched
                  ? `Respuesta simulada para ${testResult.command}`
                  : 'Sin coincidencia'}
              </span>
              <span className="text-slate-400 tabular-nums">{testResult.latencyMs} ms</span>
            </div>
            <pre className="text-xs font-mono text-slate-200 whitespace-pre-wrap leading-relaxed">
              {testResult.output}
            </pre>
          </div>
        )}
      </div>

      {/* 4A & 4B. Categorized Interactive Opening Folders with Ripple Reveal */}
      {groupedSections.length === 0 ? (
        <div className="glass-panel border rounded-3xl p-8 text-center space-y-2">
          <p className="text-xs text-slate-300">
            Ningún comando coincide con el filtro actual.
          </p>
        </div>
      ) : (
        groupedSections.map(({ theme, items }) => {
          const ThemeIcon = theme.Icon;
          const isOpen = openFolders[theme.id] !== false;
          return (
            <div
              key={theme.id}
              className="glass-panel border rounded-3xl overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.45)] transition-transform duration-300"
            >
              <RippleSurface
                onClick={() => toggleFolder(theme.id)}
                role="button"
                tabIndex={0}
                aria-expanded={isOpen}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    toggleFolder(theme.id);
                  }
                }}
                className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between gap-3 bg-slate-950/50 cursor-pointer select-none"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative w-8 h-8 rounded-xl bg-[#2ee6a8]/12 border border-[#2ee6a8]/25 flex items-center justify-center text-[#2ee6a8] shrink-0 transition-transform duration-300">
                    {isOpen ? (
                      <FolderOpen className="w-4 h-4 transition-transform duration-300 scale-105" />
                    ) : (
                      <Folder className="w-4 h-4 transition-transform duration-300" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <ThemeIcon className="w-3.5 h-3.5 text-[#2ee6a8] shrink-0" />
                      <span className="font-mono text-[#dceaff]">{theme.code}</span>
                      <span>{theme.label}</span>
                    </div>
                    <p className="text-[11px] text-slate-400 truncate">
                      {theme.description}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <span className="text-[11px] font-mono text-slate-400 tabular-nums hidden sm:inline">
                    {items.length} {items.length === 1 ? 'comando' : 'comandos'}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openCreateModal(theme.id);
                    }}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-[#2ee6a8] hover:bg-[#2ee6a8]/10 border border-[#2ee6a8]/25 transition cursor-pointer"
                  >
                    + Añadir
                  </button>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 transition-transform duration-300 ${
                      isOpen ? 'rotate-180' : 'rotate-0'
                    }`}
                  />
                </div>
              </RippleSurface>

              <div className="folder-body" data-open={isOpen ? 'true' : 'false'}>
                <div className="folder-inner">
                  <div className="divide-y divide-slate-800/70">
                    {items.length === 0 ? (
                      <div className="p-6 text-center space-y-2">
                        <p className="text-xs text-slate-400">
                          Aún no hay comandos en {theme.code} {theme.label}.
                        </p>
                        <button
                          type="button"
                          onClick={() => openCreateModal(theme.id)}
                          className="text-xs text-[#2ee6a8] hover:underline cursor-pointer"
                        >
                          Crear comando en {theme.label}
                        </button>
                      </div>
                    ) : (
                      items.map((cmd) => (
                        <div key={cmd.id} data-cmd-row className="cmd-row-opt min-w-0 w-full">
                          {renderCommandRow(cmd)}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })
      )}

      {/* 6. Shared Element Flying Title (GPU transform 0ms -> 300ms -> 600ms) */}
      {sharedFlight && (
        <div
          aria-hidden="true"
          className="fixed left-0 top-0 z-[80] pointer-events-none font-mono font-bold text-[#2ee6a8] bg-[#0b111a]/95 border border-[#2ee6a8]/40 px-3 py-1 rounded-full shadow-[0_12px_32px_rgba(46,230,168,0.28)] will-change-[transform,opacity]"
          style={{
            transform:
              sharedFlight.phase === 'fly'
                ? `translate3d(${sharedFlight.toX}px, ${sharedFlight.toY}px, 0) scale(1.06)`
                : `translate3d(${sharedFlight.fromX}px, ${sharedFlight.fromY}px, 0) scale(1)`,
            opacity: sharedFlight.phase === 'fly' ? 0.12 : 1,
            transition:
              'transform 600ms cubic-bezier(0.22, 1, 0.36, 1), opacity 600ms ease-in',
          }}
        >
          {sharedFlight.text}
        </div>
      )}

      {/* 01. Bottom Sheet: Create / Edit Command */}
      <BottomSheet
        isOpen={editingCommand !== null}
        onClose={() => setEditingCommand(null)}
        initialSnap="full"
        title={
          editingCommand?.id
            ? `Editar comando ${prefix}${editingCommand.trigger}`
            : 'Crear nuevo comando'
        }
        subtitle="Arrastra la barra superior para ajustar altura o cerrar"
        headerRight={
          <button
            type="button"
            onClick={() => setEditingCommand(null)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            aria-label="Cerrar editor"
          >
            <X className="w-4 h-4" />
          </button>
        }
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingCommand(null)}
              className="px-3.5 py-2 text-xs font-medium text-slate-400 hover:text-white cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              form="command-editor-form"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#2ee6a8] text-[#06090e] hover:bg-[#2ee6a8]/90 transition cursor-pointer disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{saving ? 'Guardando...' : 'Guardar en SQLite'}</span>
            </button>
          </div>
        }
      >
        <form id="command-editor-form" onSubmit={handleSaveCommand} className="space-y-4">
          {formError && (
            <div className="p-3 rounded-xl bg-red-950/40 border border-[#ff4d6a]/40 text-xs text-[#ff4d6a] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-slate-300 mb-1.5 block">
                Palabra clave
              </label>
              <div className="flex rounded-xl bg-slate-950 border border-slate-700 focus-within:border-[#2ee6a8] overflow-hidden">
                <span className="px-3 py-2.5 bg-slate-900 border-r border-slate-800 font-mono text-xs text-[#2ee6a8] font-bold">
                  {prefix}
                </span>
                <input
                  type="text"
                  value={formTrigger}
                  onChange={(e) => setFormTrigger(e.target.value.replace(/\s+/g, ''))}
                  disabled={editingCommand?.type === 'system'}
                  placeholder="menu"
                  className="w-full bg-transparent px-3 py-2.5 text-xs font-mono text-white placeholder-slate-500 focus:outline-none disabled:opacity-60"
                  required
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-medium text-slate-300 mb-1.5 block">
                Tema / Categoría
              </label>
              <select
                value={formCategory}
                onChange={(e) => setFormCategory(e.target.value as BotCommandCategory)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-xs text-white focus:outline-none focus:border-[#2ee6a8]"
              >
                {COMMAND_THEMES.map((theme) => (
                  <option key={theme.id} value={theme.id}>
                    {theme.code} {theme.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="text-xs font-medium text-slate-300 mb-1.5 block">
              Modo de coincidencia
            </label>
            <select
              value={formMatchMode}
              onChange={(e) => setFormMatchMode(e.target.value === 'prefix' ? 'prefix' : 'exact')}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-xs text-white focus:outline-none focus:border-[#2ee6a8]"
            >
              <option value="exact">Palabra exacta</option>
              <option value="prefix">Por prefijo inicial</option>
            </select>
          </div>

          <div>
            <label className="text-xs font-medium text-slate-300 mb-1.5 block">
              Descripción corta
            </label>
            <input
              type="text"
              value={formDescription}
              onChange={(e) => setFormDescription(e.target.value)}
              placeholder="Ej. Muestra horarios y servicios disponibles"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#2ee6a8]"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-300 mb-1.5 block">
              Respuesta que enviará el bot
            </label>
            <textarea
              rows={5}
              value={formResponse}
              onChange={(e) => setFormResponse(e.target.value)}
              placeholder="Escribe el mensaje de respuesta..."
              className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-[#2ee6a8]"
              required
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {TEMPLATE_VARIABLES.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  onClick={() =>
                    setFormResponse(
                      (prev) => `${prev}${prev.endsWith(' ') || prev === '' ? '' : ' '}${v.token}`
                    )
                  }
                  className="px-2 py-1 rounded-md text-[10px] font-mono bg-slate-900 border border-slate-800 hover:border-[#2ee6a8]/50 text-[#dceaff] hover:text-[#2ee6a8] transition cursor-pointer"
                  title={`Insertar ${v.token}`}
                >
                  + {v.token}
                </button>
              ))}
            </div>
          </div>
        </form>
      </BottomSheet>

      {/* Undo toast for Swipe-to-Delete */}
      <UndoToast
        message={
          pendingDelete
            ? `Eliminado ${prefix}${pendingDelete.cmd.trigger}`
            : null
        }
        onUndo={handleUndoDelete}
        onDismiss={handleDismissUndo}
      />
    </div>
  );
});
