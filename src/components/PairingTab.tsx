import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  ArrowRight,
  RotateCcw,
  Check,
  AlertTriangle,
  ChevronDown,
  Search,
  Trash2,
  HelpCircle,
  Terminal,
  RefreshCw,
  Power,
  Activity,
  Database,
  Globe,
} from 'lucide-react';
import {
  COUNTRY_CODES,
  CountryCode,
  formatDigitsByPattern,
  detectCountryFromPlusInput,
  PHONE_FORMAT_PATTERNS,
} from '../utils/phoneFormatter';
import { OrbitPairingDisplay } from './OrbitPairingDisplay';
import type { BotPublicStatus } from '../types/bot';

interface PairingTabProps {
  botStatus: BotPublicStatus | null;
  onStatusUpdate: (next: BotPublicStatus) => void;
  onOpenTutorial: () => void;
  onNavigateCommands: () => void;
  phoneInputRef: React.RefObject<HTMLInputElement | null>;
}

function formatDuration(secondsTotal: number): string {
  const s = Math.max(0, Math.floor(secondsTotal));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m ${sec}s`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

export const PairingTab: React.FC<PairingTabProps> = ({
  botStatus,
  onStatusUpdate,
  onOpenTutorial,
  onNavigateCommands,
  phoneInputRef,
}) => {
  const [selectedCountry, setSelectedCountry] = useState<CountryCode | null>(null);
  const [customCode, setCustomCode] = useState<string>('');
  const [rawPhoneNumber, setRawPhoneNumber] = useState('');
  const [submittedPhone, setSubmittedPhone] = useState('');
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [countrySearch, setCountrySearch] = useState('');
  const [selectedRegion, setSelectedRegion] = useState<string>('TODOS');
  const dropdownRef = useRef<HTMLDivElement>(null);

  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [copied, setCopied] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [timeLeft, setTimeLeft] = useState<number>(180);

  // Close dropdown on outside click
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Countdown timer for pairing code expiry
  useEffect(() => {
    if (!botStatus || botStatus.status !== 'waiting_pairing' || !botStatus.expiresAt) return;

    const updateRemaining = () => {
      const remaining = Math.max(0, Math.floor((botStatus.expiresAt! - Date.now()) / 1000));
      setTimeLeft(remaining);
    };
    updateRemaining();

    const interval = setInterval(updateRemaining, 1000);
    return () => clearInterval(interval);
  }, [botStatus?.expiresAt, botStatus?.status]);

  // Filter countries by search and region
  const filteredCountries = useMemo(() => {
    let list = COUNTRY_CODES;
    if (selectedRegion !== 'TODOS') {
      list = list.filter((c) => c.region === selectedRegion);
    }
    if (!countrySearch.trim()) return list;
    const q = countrySearch.toLowerCase();
    return list.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.code.includes(q) ||
        c.region.toLowerCase().includes(q)
    );
  }, [countrySearch, selectedRegion]);

  // Smart '+' detection and national phone preservation
  const handlePhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawVal = e.target.value;

    if (rawVal.includes('+')) {
      const detected = detectCountryFromPlusInput(
        rawVal,
        COUNTRY_CODES,
        selectedCountry ?? undefined
      );
      if (detected) {
        if (detected.country) {
          setSelectedCountry(detected.country);
          setCustomCode(detected.country.code);
          setRawPhoneNumber(detected.nationalDigits);
          setIsDropdownOpen(false);
          setCountrySearch('');
        } else {
          setIsDropdownOpen(true);
          setCountrySearch(detected.searchedPrefix || '');
          setRawPhoneNumber(detected.nationalDigits);
        }
        return;
      }
    }

    const digitsOnly = rawVal.replace(/\D/g, '');
    setRawPhoneNumber(digitsOnly);
  };

  const formattedNationalDigits = useMemo(() => {
    const pattern = PHONE_FORMAT_PATTERNS[customCode];
    return formatDigitsByPattern(rawPhoneNumber, pattern);
  }, [rawPhoneNumber, customCode]);

  const handleSelectCountry = (country: CountryCode) => {
    setSelectedCountry(country);
    setCustomCode(country.code);
    setErrorMessage(null);
    setIsDropdownOpen(false);
    setCountrySearch('');
  };

  const handleClearCountry = () => {
    setSelectedCountry(null);
    setCustomCode('');
    setIsDropdownOpen(false);
    setCountrySearch('');
  };

  const handleGenerateCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!selectedCountry || !customCode.trim()) {
      setErrorMessage('Debes elegir un país obligatoriamente antes de continuar.');
      return;
    }

    const cleanPrefix = customCode.replace(/\D/g, '');
    const cleanNumber = rawPhoneNumber.replace(/\D/g, '');

    if (!cleanNumber) {
      setErrorMessage('Por favor introduce tu número de WhatsApp.');
      return;
    }

    const fullInternationalPhone = `${cleanPrefix}${cleanNumber}`;
    if (fullInternationalPhone.length < 8 || fullInternationalPhone.length > 16) {
      setErrorMessage('El número telefónico debe contener entre 8 y 16 dígitos en formato internacional.');
      return;
    }

    setSubmittedPhone(`${customCode} ${formattedNationalDigits}`);
    setLoading(true);

    try {
      const res = await fetch('/api/bot/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: fullInternationalPhone }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'No se pudo iniciar la vinculación.');
      }
      if (data.bot) {
        onStatusUpdate(data.bot);
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'Error conectando con el motor Baileys.');
    } finally {
      setLoading(false);
    }
  };

  const handleCopyCode = () => {
    if (!botStatus?.pairingCode) return;
    navigator.clipboard.writeText(botStatus.pairingCode.replace(/[^A-Za-z0-9]/g, ''));
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const handleReconnectSaved = async () => {
    setErrorMessage(null);
    setActionBusy(true);
    try {
      const res = await fetch('/api/bot/reconnect', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'No se pudo reconectar.');
      }
      if (data.bot) onStatusUpdate(data.bot);
    } catch (err: any) {
      setErrorMessage(err.message || 'Error reconectando.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDisconnect = async (clearAuth: boolean) => {
    setErrorMessage(null);
    setActionBusy(true);
    try {
      const res = await fetch('/api/bot/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearAuth }),
      });
      const data = await res.json();
      if (data.bot) onStatusUpdate(data.bot);
      setConfirmUnlink(false);
      if (clearAuth) {
        setRawPhoneNumber('');
        setSubmittedPhone('');
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'No se pudo desconectar el bot.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleProbeLatency = async () => {
    setActionBusy(true);
    try {
      const res = await fetch('/api/bot/ping', { method: 'POST' });
      const data = await res.json();
      if (data.bot) onStatusUpdate(data.bot);
    } catch {
      // Ignore probe error
    } finally {
      setActionBusy(false);
    }
  };

  const status = botStatus?.status || 'disconnected';

  // STATE: CONNECTED BOT ACCOUNT
  if (status === 'connected' && botStatus) {
    return (
      <div className="w-full max-w-lg mx-auto">
        <div className="bg-[#0b111a]/75 backdrop-blur-2xl border border-slate-700/60 rounded-3xl p-6 sm:p-8 shadow-[0_25px_60px_rgba(0,0,0,0.65)] space-y-6">
          <div className="text-center space-y-3">
            <div className="relative w-24 h-24 mx-auto flex items-center justify-center select-none">
              <svg className="orbit_ring" viewBox="0 0 120 120">
                <circle
                  className="orbit_path verdict-ok active"
                  cx="60"
                  cy="60"
                  r="45"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
              <span className="orbit_hub verdict-ok" />
              <Check className="w-7 h-7 text-[#2ee6a8] z-20" />
            </div>

            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                Bot conectado y operativo
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 mt-1">
                Sesión autenticada en SQLite local y escuchando comandos en tiempo real.
              </p>
            </div>
          </div>

          {/* Account & Telemetry Summary */}
          <div className="rounded-2xl bg-slate-950/75 border border-slate-800/90 divide-y divide-slate-800/80 text-xs">
            <div className="px-4 py-3 flex items-center justify-between gap-2">
              <span className="text-slate-400">Cuenta vinculada</span>
              <span className="font-semibold text-white">
                {botStatus.connectedUser?.name || 'WhatsApp Bot'}
              </span>
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-2">
              <span className="text-slate-400">Número</span>
              <span className="font-mono text-[#2ee6a8] tabular-nums">
                {botStatus.connectedUser?.phone || botStatus.phoneNumber}
              </span>
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-2">
              <span className="text-slate-400">Latencia WhatsApp</span>
              <span className="font-mono text-slate-200 tabular-nums">
                {botStatus.lastLatencyMs !== null ? `${botStatus.lastLatencyMs} ms` : 'Midiendo...'}
              </span>
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-2">
              <span className="text-slate-400">Tiempo activo servidor</span>
              <span className="font-mono text-slate-200 tabular-nums">
                {formatDuration(botStatus.uptimeSeconds)}
              </span>
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-2">
              <span className="text-slate-400 flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5 text-[#dceaff]" />
                <span>Persistencia SQLite</span>
              </span>
              <span className="font-mono text-slate-300 tabular-nums">
                {(botStatus.diagnostics.sizeBytes / 1024).toFixed(1)} KB
              </span>
            </div>
          </div>

          {errorMessage && (
            <div className="p-3 rounded-xl bg-red-950/40 border border-[#ff4d6a]/40 text-[#ff4d6a] text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Primary Actions */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={onNavigateCommands}
              className="py-3 px-4 rounded-xl font-semibold text-xs text-[#06090e] bg-[#2ee6a8] hover:bg-[#2ee6a8]/90 transition flex items-center justify-center gap-2 cursor-pointer"
            >
              <Terminal className="w-4 h-4" />
              <span>Administrar comandos</span>
            </button>
            <button
              type="button"
              onClick={handleProbeLatency}
              disabled={actionBusy}
              className="py-3 px-4 rounded-xl font-medium text-xs text-slate-200 bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <Activity className={`w-4 h-4 text-[#dceaff] ${actionBusy ? 'animate-pulse' : ''}`} />
              <span>Probar latencia</span>
            </button>
          </div>

          {/* Disconnect / Unlink controls */}
          <div className="pt-2 border-t border-slate-800/80 flex flex-col gap-2.5">
            {!confirmUnlink ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => handleDisconnect(false)}
                  disabled={actionBusy}
                  className="inline-flex items-center gap-1.5 text-slate-400 hover:text-white transition cursor-pointer disabled:opacity-50"
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>Pausar socket (mantener sesión)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmUnlink(true)}
                  disabled={actionBusy}
                  className="inline-flex items-center gap-1.5 text-slate-400 hover:text-[#ff4d6a] transition cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Desvincular y borrar auth</span>
                </button>
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-red-950/30 border border-[#ff4d6a]/30 flex flex-col sm:flex-row items-center justify-between gap-2.5 text-xs">
                <span className="text-slate-200">
                  ¿Cerrar sesión en WhatsApp y borrar llaves de SQLite?
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setConfirmUnlink(false)}
                    className="px-2.5 py-1.5 rounded-lg text-slate-300 hover:text-white bg-slate-900 border border-slate-700 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDisconnect(true)}
                    disabled={actionBusy}
                    className="px-2.5 py-1.5 rounded-lg font-semibold text-white bg-[#ff4d6a] hover:bg-[#ff4d6a]/90 cursor-pointer disabled:opacity-50"
                  >
                    Sí, desvincular
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // STATE: WAITING PAIRING CODE OR COMPLETING HANDSHAKE
  if ((status === 'waiting_pairing' || status === 'pairing_device') && botStatus?.pairingCode) {
    return (
      <div className="w-full max-w-md mx-auto">
        <div className="bg-[#0b111a]/75 backdrop-blur-2xl border border-slate-700/60 rounded-3xl p-6 sm:p-8 shadow-[0_25px_60px_rgba(0,0,0,0.65)] space-y-6">
          <OrbitPairingDisplay
            pairingCode={botStatus.pairingCode}
            status={status === 'pairing_device' ? 'pairing_device' : 'waiting_pairing'}
            timeLeft={timeLeft}
            maskedPhone={botStatus.phoneNumber || undefined}
            displayPhone={submittedPhone || botStatus.phoneNumber || undefined}
            onEditPhone={() => handleDisconnect(true)}
            onCopy={handleCopyCode}
            copied={copied}
          />

          <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#2ee6a8] opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-[#2ee6a8]" />
              </span>
              <span className="font-medium text-slate-200 text-xs">
                {status === 'pairing_device'
                  ? 'Finalizando handshake y guardando llaves en SQLite...'
                  : 'Esperando que introduzcas el código en tu teléfono...'}
              </span>
            </div>
          </div>

          <div className="pt-1 text-center">
            <button
              type="button"
              onClick={() => handleDisconnect(true)}
              disabled={actionBusy}
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-[#ff4d6a] transition cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Cancelar vinculación</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // STATE: CONNECTING / PREPARING CODE
  if (loading || status === 'connecting' || status === 'pairing_device') {
    return (
      <div className="w-full max-w-md mx-auto">
        <div className="bg-[#0b111a]/75 backdrop-blur-2xl border border-slate-700/60 rounded-3xl p-8 text-center shadow-[0_25px_60px_rgba(0,0,0,0.65)]">
          <div className="relative w-28 h-28 mx-auto flex items-center justify-center mb-4 select-none">
            <svg className="orbit_ring" viewBox="0 0 120 120">
              <circle
                className="orbit_path active"
                cx="60"
                cy="60"
                r="45"
                vectorEffect="non-scaling-stroke"
              />
              <circle
                className="orbit_path"
                cx="60"
                cy="60"
                r="30"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            <span className="orbit_hub" />
          </div>

          <h2 className="text-xl font-bold text-white mb-2">
            Conectando con WhatsApp...
          </h2>
          <p className="text-xs text-slate-300 mb-5">
            {botStatus?.statusMessage || 'Estableciendo canal cifrado con Baileys...'}
          </p>

          {(submittedPhone || botStatus?.phoneNumber) && (
            <div className="inline-flex items-center gap-2 text-xs font-mono text-slate-300 bg-slate-950/80 px-3.5 py-2 rounded-xl border border-slate-800 shadow-inner">
              <span>Dispositivo:</span>
              <span className="text-[#2ee6a8] font-bold">
                {submittedPhone || botStatus?.phoneNumber}
              </span>
            </div>
          )}

          <div className="mt-6">
            <button
              type="button"
              onClick={() => handleDisconnect(true)}
              className="text-xs text-slate-400 hover:text-white transition font-mono cursor-pointer"
            >
              Cancelar proceso
            </button>
          </div>
        </div>
      </div>
    );
  }

  // STATE: IDLE / INPUT FORM (OR SAVED DISCONNECTED SESSION)
  const hasSavedAuth = Boolean(botStatus?.diagnostics?.authRegistered);

  return (
    <div className="w-full max-w-md mx-auto space-y-4">
      {hasSavedAuth && (
        <div className="bg-[#0b111a]/75 backdrop-blur-2xl border border-[#2ee6a8]/35 rounded-2xl p-4 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-xs font-semibold text-white flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-[#2ee6a8]" />
              <span>Sesión previa guardada en SQLite</span>
            </div>
            <p className="text-[11px] text-slate-300">
              Puedes reconectar sin volver a pedir código, o borrar la sesión para vincular otro número.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleReconnectSaved}
              disabled={actionBusy}
              className="px-3 py-2 rounded-xl text-xs font-semibold bg-[#2ee6a8] text-[#06090e] hover:bg-[#2ee6a8]/90 transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${actionBusy ? 'animate-spin' : ''}`} />
              <span>Reconectar</span>
            </button>
            <button
              type="button"
              onClick={() => handleDisconnect(true)}
              disabled={actionBusy}
              className="p-2 rounded-xl text-slate-400 hover:text-[#ff4d6a] bg-slate-950/70 border border-slate-800 transition cursor-pointer"
              title="Borrar sesión guardada"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      <div className="bg-[#0b111a]/75 backdrop-blur-2xl border border-slate-700/60 rounded-3xl p-6 sm:p-8 shadow-[0_25px_60px_rgba(0,0,0,0.65)] relative">
        <div className="text-center space-y-1 mb-6">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            Ingresa el número de teléfono
          </h1>
          <p className="text-xs sm:text-sm text-slate-300">
            Vincula tu WhatsApp por Pairing Code y activa el bot en SQLite local.
          </p>
        </div>

        {(errorMessage || (status === 'error' && botStatus?.lastError)) && (
          <div className="mb-5 p-3.5 rounded-xl bg-red-950/40 border border-[#ff4d6a]/40 text-[#ff4d6a] text-xs flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#ff4d6a]" />
            <span>{errorMessage || botStatus?.lastError}</span>
          </div>
        )}

        <form onSubmit={handleGenerateCode} className="space-y-4">
          {/* 1. Country Selector */}
          <div className="relative" ref={dropdownRef}>
            <label className="text-xs font-medium text-slate-300 mb-1.5 flex items-center justify-between">
              <span>País</span>
              {!selectedCountry && (
                <span className="text-[11px] text-amber-400/90 font-normal">
                  Selección obligatoria
                </span>
              )}
            </label>
            <button
              type="button"
              onClick={() => setIsDropdownOpen(!isDropdownOpen)}
              className="w-full px-4 py-3 rounded-xl bg-slate-950/80 border border-slate-700/80 hover:border-slate-600 flex items-center justify-between text-sm text-white transition focus:outline-none focus:ring-2 focus:ring-[#2ee6a8]/30 shadow-inner cursor-pointer"
            >
              <div className="flex items-center gap-2.5 truncate">
                {selectedCountry ? (
                  <>
                    <span className="text-lg">{selectedCountry.flag}</span>
                    <span className="font-medium truncate">{selectedCountry.name}</span>
                  </>
                ) : (
                  <>
                    <Globe className="w-4 h-4 text-slate-400 shrink-0" />
                    <span className="font-medium text-slate-400 truncate">No elegido</span>
                  </>
                )}
              </div>
              <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
            </button>

            {isDropdownOpen && (
              <div className="absolute top-full left-0 right-0 mt-2 max-h-80 bg-[#0b111a] border border-slate-700 rounded-2xl shadow-2xl z-50 overflow-hidden flex flex-col backdrop-blur-xl">
                <div className="p-2.5 border-b border-slate-800 bg-slate-950/90">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
                    <input
                      type="text"
                      placeholder="Buscar país, prefijo o región..."
                      value={countrySearch}
                      onChange={(e) => setCountrySearch(e.target.value)}
                      className="w-full bg-[#0b111a] border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#2ee6a8]"
                      autoFocus
                    />
                  </div>

                  <div className="flex items-center gap-1 mt-2 overflow-x-auto pb-0.5 text-[10px] font-mono">
                    {['TODOS', 'LATAM', 'Norteamérica', 'Europa', 'Asia'].map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setSelectedRegion(r)}
                        className={`px-2 py-0.5 rounded transition whitespace-nowrap cursor-pointer ${
                          selectedRegion === r
                            ? 'bg-[#2ee6a8]/20 text-[#2ee6a8] font-bold'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="overflow-y-auto flex-1 p-1">
                  <button
                    type="button"
                    onClick={handleClearCountry}
                    className={`w-full text-left px-3 py-2 text-xs rounded-lg flex items-center justify-between hover:bg-slate-800 transition cursor-pointer mb-1 border-b border-slate-800/70 ${
                      !selectedCountry
                        ? 'bg-slate-800 font-semibold text-white'
                        : 'text-slate-400'
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Globe className="w-4 h-4 text-slate-400 shrink-0" />
                      <span>No elegido</span>
                    </span>
                    <span className="font-mono text-slate-500 text-[11px] shrink-0 ml-2">
                      --
                    </span>
                  </button>

                  {filteredCountries.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-500">
                      No se encontraron países.
                    </div>
                  ) : (
                    filteredCountries.map((c) => (
                      <button
                        key={`${c.code}-${c.name}`}
                        type="button"
                        onClick={() => handleSelectCountry(c)}
                        className={`w-full text-left px-3 py-2 text-xs rounded-lg flex items-center justify-between hover:bg-slate-800 text-slate-200 transition cursor-pointer ${
                          selectedCountry?.code === c.code && selectedCountry?.name === c.name
                            ? 'bg-slate-800 font-semibold text-white'
                            : ''
                        }`}
                      >
                        <span className="flex items-center gap-2 truncate">
                          <span className="text-base">{c.flag}</span>
                          <span className="truncate">{c.name}</span>
                        </span>
                        <span className="font-mono text-slate-400 text-[11px] shrink-0 ml-2">
                          {c.code}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 2. Phone Number */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-slate-300">
                Número de teléfono
              </label>
              <button
                type="button"
                onClick={onOpenTutorial}
                className="text-[11px] text-[#2ee6a8] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <HelpCircle className="w-3 h-3" />
                <span>Ver tutorial</span>
              </button>
            </div>

            <div className="flex rounded-xl bg-slate-950/80 border border-slate-700/80 focus-within:border-[#2ee6a8] focus-within:ring-2 focus-within:ring-[#2ee6a8]/25 transition overflow-hidden shadow-inner">
              <div
                className={`px-3.5 py-3 border-r border-slate-800/80 bg-slate-900/60 flex items-center justify-center min-w-[3.25rem] select-none font-mono text-sm font-bold ${
                  customCode ? 'text-[#2ee6a8]' : 'text-slate-500'
                }`}
                aria-label="Prefijo telefónico"
              >
                {customCode}
              </div>

              <input
                ref={phoneInputRef}
                type="tel"
                inputMode="tel"
                value={formattedNationalDigits}
                onChange={handlePhoneChange}
                placeholder={
                  customCode
                    ? PHONE_FORMAT_PATTERNS[customCode]?.replace(/#/g, '•') || '1234 5678'
                    : 'Elige un país o escribe +código...'
                }
                className="w-full bg-transparent px-3.5 py-3 text-white text-base tracking-wider placeholder-slate-600 focus:outline-none font-mono font-medium"
                autoFocus
              />
            </div>

            <p className="text-[11px] text-slate-400 font-mono flex items-center justify-between gap-2">
              <span>
                {customCode
                  ? `Espaciado auto: ${PHONE_FORMAT_PATTERNS[customCode] || '#### ####'}`
                  : 'Prefijo vacío hasta elegir país'}
              </span>
              <span className="text-[#2ee6a8]/90">Escribe o pega con + para auto-país</span>
            </p>
          </div>

          <button
            type="submit"
            disabled={loading || !selectedCountry || !customCode.trim() || !rawPhoneNumber.trim()}
            className="w-full mt-3 py-3.5 px-4 rounded-xl font-semibold text-[#06090e] bg-[#2ee6a8] hover:bg-[#2ee6a8]/90 disabled:opacity-50 disabled:cursor-not-allowed transition flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(46,230,168,0.25)] active:scale-[0.99] cursor-pointer"
          >
            {loading ? (
              <>
                <RotateCcw className="w-4 h-4 animate-spin text-[#06090e]" />
                <span>Solicitando Pairing Code...</span>
              </>
            ) : (
              <>
                <span>Siguiente</span>
                <ArrowRight className="w-4 h-4 text-[#06090e]" />
              </>
            )}
          </button>
        </form>

        <div className="mt-6 pt-5 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400">
          <span>Motor Baileys</span>
          <span aria-hidden="true">·</span>
          <span>Auth SQLite local</span>
          <span aria-hidden="true">·</span>
          <span>Autoalojado</span>
        </div>
      </div>
    </div>
  );
};
