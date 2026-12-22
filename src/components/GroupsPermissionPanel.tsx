import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Users,
  RefreshCw,
  Search,
  ShieldCheck,
  ShieldOff,
  AlertTriangle,
  Lock,
  Check,
  CheckCheck,
  Ban,
  Crown,
  Smartphone,
} from 'lucide-react';
import type {
  BotGroupInfo,
  BotGroupsResponse,
  BotPublicStatus,
  BotSettings,
  GroupFilterMode,
} from '../types/bot';
import { NeumorphicSwitch } from './ui/TactileSwitches';

interface GroupsPermissionPanelProps {
  settings: BotSettings;
  botStatus: BotPublicStatus | null;
  onSettingsSaved: (next: BotSettings) => void;
}

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'G';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export const GroupsPermissionPanel: React.FC<GroupsPermissionPanelProps> = ({
  settings,
  botStatus,
  onSettingsSaved,
}) => {
  const [groups, setGroups] = useState<BotGroupInfo[]>([]);
  const [account, setAccount] = useState<BotPublicStatus['connectedUser']>(
    botStatus?.connectedUser || null
  );
  const [connected, setConnected] = useState<boolean>(botStatus?.status === 'connected');
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [bulkSaving, setBulkSaving] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const isBotOnline = botStatus?.status === 'connected';
  const mode: GroupFilterMode = settings.groupFilterMode || 'all_except_blocked';

  const flashFeedback = useCallback((msg: string) => {
    setFeedbackMsg(msg);
    setTimeout(() => {
      setFeedbackMsg((curr) => (curr === msg ? null : curr));
    }, 2400);
  }, []);

  const fetchGroups = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const url = forceRefresh ? '/api/bot/groups?refresh=1' : '/api/bot/groups';
      const res = await fetch(url, { cache: 'no-store' });
      const data: BotGroupsResponse = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'No se pudieron cargar los grupos.');
      }
      setConnected(data.connected);
      setAccount(data.account || null);
      setGroups(Array.isArray(data.groups) ? data.groups : []);
      setUpdatedAt(data.updatedAt || null);
      if (data.error) {
        setErrorMsg(data.error);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error consultando los grupos de la cuenta.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchGroups(false);
  }, [isBotOnline, fetchGroups]);

  useEffect(() => {
    if (botStatus?.connectedUser) {
      setAccount(botStatus.connectedUser);
    }
    setConnected(botStatus?.status === 'connected');
  }, [botStatus?.connectedUser, botStatus?.status]);

  const computeEffectiveAllowed = useCallback(
    (groupId: string): boolean => {
      if (mode === 'only_allowed') {
        return settings.allowedGroups.includes(groupId);
      }
      return !settings.blockedGroups.includes(groupId);
    },
    [mode, settings.allowedGroups, settings.blockedGroups]
  );

  const visibleGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const mapped = groups.map((g) => ({
      ...g,
      allowed: computeEffectiveAllowed(g.id),
    }));
    if (!q) return mapped;
    return mapped.filter(
      (g) => g.subject.toLowerCase().includes(q) || g.id.toLowerCase().includes(q)
    );
  }, [groups, searchQuery, computeEffectiveAllowed]);

  const stats = useMemo(() => {
    const total = groups.length;
    const allowedCount = groups.filter((g) => computeEffectiveAllowed(g.id)).length;
    return { total, allowedCount, blockedCount: Math.max(0, total - allowedCount) };
  }, [groups, computeEffectiveAllowed]);

  const handleModeChange = async (nextMode: GroupFilterMode) => {
    if (nextMode === mode || bulkSaving) return;
    setBulkSaving(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/bot/groups', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupFilterMode: nextMode }),
      });
      const data: BotGroupsResponse = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'No se pudo cambiar el modo de filtrado.');
      }
      if (Array.isArray(data.groups)) setGroups(data.groups);
      if (data.settings) onSettingsSaved(data.settings);
      flashFeedback(
        nextMode === 'only_allowed'
          ? 'Modo actualizado: solo grupos seleccionados.'
          : 'Modo actualizado: todos excepto bloqueados.'
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error guardando el modo de grupos.');
    } finally {
      setBulkSaving(false);
    }
  };

  const handleToggleGroup = async (group: BotGroupInfo, nextAllowed: boolean) => {
    setSavingId(group.id);
    setErrorMsg(null);

    const prevGroups = groups;
    setGroups((curr) =>
      curr.map((g) => (g.id === group.id ? { ...g, allowed: nextAllowed } : g))
    );

    try {
      const res = await fetch('/api/bot/groups', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupId: group.id, allowed: nextAllowed }),
      });
      const data: BotGroupsResponse = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'No se pudo actualizar el grupo.');
      }
      if (Array.isArray(data.groups)) setGroups(data.groups);
      if (data.settings) onSettingsSaved(data.settings);
      flashFeedback(
        `${group.subject}: ${nextAllowed ? 'permitido' : 'bloqueado'}`
      );
    } catch (err: any) {
      setGroups(prevGroups);
      setErrorMsg(err?.message || 'Error actualizando el permiso del grupo.');
    } finally {
      setSavingId(null);
    }
  };

  const handleBulkAction = async (allowAll: boolean) => {
    if (groups.length === 0 || bulkSaving) return;
    setBulkSaving(true);
    setErrorMsg(null);
    try {
      const allIds = groups.map((g) => g.id);
      const payload =
        mode === 'only_allowed'
          ? { allowedGroups: allowAll ? allIds : [] }
          : { blockedGroups: allowAll ? [] : allIds };

      const res = await fetch('/api/bot/groups', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data: BotGroupsResponse = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'No se pudo aplicar el cambio masivo.');
      }
      if (Array.isArray(data.groups)) setGroups(data.groups);
      if (data.settings) onSettingsSaved(data.settings);
      flashFeedback(allowAll ? 'Todos los grupos permitidos.' : 'Todos los grupos bloqueados.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error aplicando cambios a los grupos.');
    } finally {
      setBulkSaving(false);
    }
  };

  const globalPaused = !settings.replyOthers || !settings.replyInGroups;

  return (
    <div className="glass-panel border rounded-3xl p-5 sm:p-6 shadow-[0_25px_60px_rgba(0,0,0,0.5)] space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Users className="w-4 h-4 text-[#2ee6a8] shrink-0" />
            <span>Control por Grupo</span>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            Elige en qué grupos puede responder el bot a terceros. También puedes usar{' '}
            <code className="font-mono text-[#dceaff]">{settings.prefix}permisos grupo on/off</code>{' '}
            dentro de cualquier grupo.
          </p>
        </div>

        <button
          type="button"
          onClick={() => fetchGroups(true)}
          disabled={loading || !connected}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-900/90 border border-slate-700/80 text-slate-200 hover:text-white hover:border-[#2ee6a8]/50 transition cursor-pointer disabled:opacity-50 shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#2ee6a8]' : ''}`} />
          <span>{loading ? 'Actualizando...' : 'Actualizar'}</span>
        </button>
      </div>

      {/* Connected Account Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-slate-950/75 border border-slate-800/80 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <Smartphone className={`w-3.5 h-3.5 shrink-0 ${connected ? 'text-[#2ee6a8]' : 'text-slate-500'}`} />
          {connected && account ? (
            <span className="text-slate-200 truncate">
              Cuenta vinculada: <strong className="text-white">{account.name}</strong>{' '}
              <span className="font-mono text-slate-400">({account.phone})</span>
            </span>
          ) : (
            <span className="text-slate-400">
              Sin conexión activa. Vincula tu cuenta en la pestaña <strong className="text-slate-200">Vincular</strong> para cargar los grupos.
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums shrink-0">
          {connected && stats.total > 0 && (
            <>
              <span className="text-[#2ee6a8]">{stats.allowedCount} permitidos</span>
              <span className={stats.blockedCount > 0 ? 'text-amber-300' : 'text-slate-500'}>
                {stats.blockedCount} bloqueados
              </span>
            </>
          )}
          {updatedAt && (
            <span className="text-slate-500 hidden sm:inline">
              {new Date(updatedAt).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
        </div>
      </div>

      {/* Global pause warning */}
      {globalPaused && (
        <div className="p-3 rounded-xl bg-amber-950/35 border border-amber-500/40 text-xs text-amber-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
          <span>
            {!settings.replyOthers
              ? 'Responder a otros usuarios está desactivado globalmente. '
              : 'Permitir en grupos está desactivado globalmente. '}
            Tus preferencias por grupo quedarán guardadas y se aplicarán al reactivarlo.
          </span>
        </div>
      )}

      {/* Filter Mode Selector */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => handleModeChange('all_except_blocked')}
          disabled={bulkSaving}
          className={`p-3 rounded-2xl border text-left transition cursor-pointer disabled:opacity-60 ${
            mode === 'all_except_blocked'
              ? 'bg-[#2ee6a8]/12 border-[#2ee6a8]/70 text-white'
              : 'bg-slate-950/70 border-slate-800/80 text-slate-400 hover:text-white hover:border-slate-700'
          }`}
        >
          <div className="flex items-center gap-2 text-xs font-semibold">
            <ShieldCheck className={`w-3.5 h-3.5 ${mode === 'all_except_blocked' ? 'text-[#2ee6a8]' : 'text-slate-500'}`} />
            <span>Todos excepto bloqueados</span>
          </div>
          <p className="text-[11px] text-slate-400 mt-1">
            Permite responder por defecto y desactiva solo los grupos que bloquees.
          </p>
        </button>

        <button
          type="button"
          onClick={() => handleModeChange('only_allowed')}
          disabled={bulkSaving}
          className={`p-3 rounded-2xl border text-left transition cursor-pointer disabled:opacity-60 ${
            mode === 'only_allowed'
              ? 'bg-[#2ee6a8]/12 border-[#2ee6a8]/70 text-white'
              : 'bg-slate-950/70 border-slate-800/80 text-slate-400 hover:text-white hover:border-slate-700'
          }`}
        >
          <div className="flex items-center gap-2 text-xs font-semibold">
            <ShieldOff className={`w-3.5 h-3.5 ${mode === 'only_allowed' ? 'text-[#2ee6a8]' : 'text-slate-500'}`} />
            <span>Solo grupos seleccionados</span>
          </div>
          <p className="text-[11px] text-slate-400 mt-1">
            Más seguro: ignora grupos nuevos hasta que los habilites aquí manualmente.
          </p>
        </button>
      </div>

      {/* Error & Feedback */}
      {errorMsg && (
        <div className="p-3 rounded-xl bg-red-950/40 border border-[#ff4d6a]/40 text-xs text-[#ff4d6a] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {feedbackMsg && !errorMsg && (
        <div className="text-xs text-[#2ee6a8] font-medium flex items-center gap-1.5">
          <Check className="w-3.5 h-3.5 shrink-0" />
          <span>{feedbackMsg}</span>
        </div>
      )}

      {/* Search + Bulk Actions */}
      {groups.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar grupo por nombre..."
              className="w-full bg-slate-950/80 border border-slate-700/80 rounded-xl pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#2ee6a8]"
            />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleBulkAction(true)}
              disabled={bulkSaving}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[11px] font-semibold bg-slate-900/90 border border-slate-700/80 text-[#2ee6a8] hover:border-[#2ee6a8]/60 transition cursor-pointer disabled:opacity-50"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>Permitir todos</span>
            </button>
            <button
              type="button"
              onClick={() => handleBulkAction(false)}
              disabled={bulkSaving}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[11px] font-semibold bg-slate-900/90 border border-slate-700/80 text-slate-300 hover:text-white hover:border-amber-500/50 transition cursor-pointer disabled:opacity-50"
            >
              <Ban className="w-3.5 h-3.5" />
              <span>Bloquear todos</span>
            </button>
          </div>
        </div>
      )}

      {/* Groups List */}
      {loading && groups.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-400">
          Cargando grupos desde WhatsApp...
        </div>
      ) : groups.length === 0 ? (
        <div className="rounded-2xl bg-slate-950/60 border border-slate-800/80 p-6 text-center space-y-1.5">
          <Users className="w-5 h-5 text-slate-500 mx-auto" />
          <p className="text-xs font-medium text-slate-300">
            {connected
              ? 'No se encontraron grupos en esta cuenta todavía.'
              : 'Conecta el bot para ver y elegir tus grupos de WhatsApp.'}
          </p>
          <p className="text-[11px] text-slate-500">
            {connected
              ? 'Pulsa Actualizar después de unirte a un grupo.'
              : 'Tus reglas guardadas permanecen en SQLite.'}
          </p>
        </div>
      ) : visibleGroups.length === 0 ? (
        <div className="py-6 text-center text-xs text-slate-400">
          No hay grupos que coincidan con &quot;{searchQuery}&quot;.
        </div>
      ) : (
        <div className="rounded-2xl bg-slate-950/70 border border-slate-800/90 divide-y divide-slate-800/75 max-h-[380px] overflow-y-auto">
          {visibleGroups.map((group) => {
            const isBusy = savingId === group.id || bulkSaving;
            return (
              <div
                key={group.id}
                className="flex items-center justify-between gap-3 px-3.5 py-3 hover:bg-slate-900/45 transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center text-xs font-bold shrink-0 border ${
                      group.allowed
                        ? 'bg-[#2ee6a8]/12 border-[#2ee6a8]/35 text-[#2ee6a8]'
                        : 'bg-slate-900 border-slate-700/80 text-slate-500'
                    }`}
                  >
                    {getInitials(group.subject)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`text-xs font-semibold truncate ${
                          group.allowed ? 'text-white' : 'text-slate-400'
                        }`}
                      >
                        {group.subject}
                      </span>
                      {group.isAdmin && (
                        <span
                          title={group.isBotSuperAdmin ? 'Creador del grupo' : 'Admin del grupo'}
                          className="text-amber-300 shrink-0"
                        >
                          <Crown className="w-3 h-3" />
                        </span>
                      )}
                      {group.announce && (
                        <span title="Solo admins pueden enviar mensajes" className="text-slate-400 shrink-0">
                          <Lock className="w-3 h-3" />
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-slate-400 tabular-nums">
                      <span>
                        {group.participantsCount}{' '}
                        {group.participantsCount === 1 ? 'miembro' : 'miembros'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className={group.allowed ? 'text-[#2ee6a8]' : 'text-slate-500'}>
                        {group.allowed ? 'Permitido' : 'Bloqueado'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className={isBusy ? 'opacity-60 pointer-events-none shrink-0' : 'shrink-0'}>
                  <NeumorphicSwitch
                    checked={group.allowed}
                    onChange={(next) => handleToggleGroup(group, next)}
                    label={`${group.allowed ? 'Bloquear' : 'Permitir'} bot en ${group.subject}`}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
