import React, { useState, useMemo } from 'react';
import {
  Search,
  Download,
  Trash2,
  RefreshCw,
  ScrollText,
} from 'lucide-react';
import type { BotLogRecord } from '../types/bot';
import { PullToRefresh } from './gestures/PullToRefresh';

interface LogsTabProps {
  logs: BotLogRecord[];
  onRefresh: () => void | Promise<void>;
  onLogsCleared: (next: BotLogRecord[]) => void;
}

type LogFilter = 'all' | 'command' | 'system' | 'error';

export const LogsTab: React.FC<LogsTabProps> = ({
  logs,
  onRefresh,
  onLogsCleared,
}) => {
  const [filter, setFilter] = useState<LogFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const filteredLogs = useMemo(() => {
    return logs.filter((log) => {
      if (filter === 'command' && log.level !== 'command') return false;
      if (filter === 'system' && log.source !== 'system' && log.source !== 'panel') return false;
      if (filter === 'error' && log.level !== 'error' && log.level !== 'warn') return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${log.command || ''} ${log.sender || ''} ${log.summary} ${log.source}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [logs, filter, searchQuery]);

  const handleClear = async () => {
    setClearing(true);
    try {
      const res = await fetch('/api/logs', { method: 'DELETE' });
      const data = await res.json();
      if (res.ok && data.logs) {
        onLogsCleared(data.logs);
      }
    } finally {
      setClearing(false);
      setConfirmClear(false);
    }
  };

  const levelBadgeColor = (level: BotLogRecord['level']) => {
    if (level === 'command') return 'text-[#2ee6a8]';
    if (level === 'error') return 'text-[#ff4d6a]';
    if (level === 'warn') return 'text-amber-400';
    return 'text-[#dceaff]';
  };

  const formatTime = (ts: number) => {
    try {
      return new Date(ts).toLocaleTimeString('es-ES', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      return '--:--:--';
    }
  };

  return (
    <div className="w-full max-w-4xl mx-auto space-y-5">
      <div className="bg-[#0b111a]/75 backdrop-blur-2xl border border-slate-700/60 rounded-3xl p-5 sm:p-6 shadow-[0_25px_60px_rgba(0,0,0,0.6)] space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
              Registro de actividad e historial
            </h1>
            <p className="text-xs text-slate-300 mt-0.5">
              Flujo en tiempo real almacenado en SQLite local (<span className="font-mono tabular-nums">{logs.length}</span> registros).
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={onRefresh}
              className="px-3 py-2 rounded-xl text-xs font-medium text-slate-300 hover:text-white bg-slate-900/90 border border-slate-800 hover:border-slate-700 transition flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Actualizar</span>
            </button>

            <a
              href="/api/logs/export"
              download="whatsapp-bot-logs.json"
              className="px-3 py-2 rounded-xl text-xs font-medium text-[#dceaff] hover:text-white bg-slate-900/90 border border-slate-800 hover:border-slate-700 transition flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar JSON</span>
            </a>

            {!confirmClear ? (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="px-3 py-2 rounded-xl text-xs font-medium text-slate-400 hover:text-[#ff4d6a] bg-slate-900/90 border border-slate-800 hover:border-slate-700 transition flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Limpiar</span>
              </button>
            ) : (
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-red-950/40 border border-[#ff4d6a]/40 text-xs">
                <span className="text-slate-200">¿Borrar historial?</span>
                <button
                  type="button"
                  onClick={handleClear}
                  disabled={clearing}
                  className="font-semibold text-[#ff4d6a] hover:underline cursor-pointer"
                >
                  Sí
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="text-slate-300 hover:text-white cursor-pointer"
                >
                  No
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Filter & Search Row */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="flex items-center gap-1 bg-slate-950/80 border border-slate-800 rounded-xl p-1 overflow-x-auto">
            {(
              [
                { id: 'all', label: 'Todos' },
                { id: 'command', label: 'Comandos' },
                { id: 'system', label: 'Sistema' },
                { id: 'error', label: 'Alertas' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFilter(item.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition whitespace-nowrap cursor-pointer ${
                  filter === item.id
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="relative flex-1 sm:max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-3" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar usuario, comando o detalle..."
              className="w-full bg-slate-950/80 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#dceaff]/50"
            />
          </div>
        </div>
      </div>

      {/* Log Stream List */}
      <div className="bg-[#0b111a]/75 backdrop-blur-2xl border border-slate-700/60 rounded-3xl overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.5)]">
        {filteredLogs.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <ScrollText className="w-6 h-6 text-slate-500 mx-auto" />
            <p className="text-xs font-medium text-slate-300">
              No hay eventos registrados con los filtros actuales.
            </p>
            <p className="text-[11px] text-slate-500">
              Cada comando ejecutado desde WhatsApp o prueba del panel aparecerá aquí al instante.
            </p>
          </div>
        ) : (
          <PullToRefresh onRefresh={onRefresh} threshold={70} className="max-h-[540px]">
            <div className="divide-y divide-slate-800/70">
              {filteredLogs.map((entry) => (
              <div
                key={entry.id}
                className="px-4 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-slate-900/40 transition text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                      {formatTime(entry.createdAt)}
                    </span>
                    <span className={`font-mono text-[11px] font-semibold uppercase ${levelBadgeColor(entry.level)}`}>
                      {entry.level}
                    </span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="text-[11px] text-slate-400">{entry.source}</span>
                    {entry.command && (
                      <>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <code className="font-mono text-[11px] text-[#2ee6a8] font-semibold">
                          {entry.command}
                        </code>
                      </>
                    )}
                    {entry.sender && (
                      <>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="text-[11px] text-slate-300 truncate max-w-[200px]">
                          {entry.sender}
                        </span>
                      </>
                    )}
                  </div>
                  <p className="text-slate-200 text-xs">{entry.summary}</p>
                </div>

                {entry.latencyMs !== null && (
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                    {entry.latencyMs} ms
                  </span>
                )}
              </div>
            ))}
            </div>
          </PullToRefresh>
        )}
      </div>
    </div>
  );
};
