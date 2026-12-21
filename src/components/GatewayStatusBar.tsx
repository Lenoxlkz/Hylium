import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, Check } from 'lucide-react';
import type { BotPublicStatus } from '../types/bot';

interface GatewayStatusBarProps {
  botStatus?: BotPublicStatus | null;
  className?: string;
}

/**
 * Unified single-capsule server status button.
 * Combines live indicator dot, short state label, measured latency, and
 * click-to-ping refresh inside one cohesive pill.
 */
export const GatewayStatusBar: React.FC<GatewayStatusBarProps> = ({
  botStatus,
  className = '',
}) => {
  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [statusText, setStatusText] = useState<string>('Listo');
  const [isTesting, setIsTesting] = useState<boolean>(false);
  const [lastChecked, setLastChecked] = useState<Date>(new Date());
  const [justTested, setJustTested] = useState<boolean>(false);

  const checkLatency = useCallback(async () => {
    setIsTesting(true);
    const startTime = performance.now();
    try {
      const res = await fetch('/api/bot/ping', {
        method: 'POST',
        cache: 'no-store',
      });
      const roundtripTime = Math.round(performance.now() - startTime);
      const data = await res.json();

      if (res.ok && data.ok) {
        setIsOnline(true);
        const measured =
          typeof data.latencyMs === 'number' && data.latencyMs > 0
            ? data.latencyMs
            : roundtripTime;
        setLatencyMs(measured);
        setStatusText(data.statusText === 'Servidor listo' ? 'Listo' : data.statusText || 'Listo');
      } else {
        setIsOnline(false);
        setStatusText('Sin señal');
        setLatencyMs(null);
      }
    } catch {
      setIsOnline(false);
      setStatusText('Offline');
      setLatencyMs(null);
    } finally {
      setIsTesting(false);
      setLastChecked(new Date());
      setJustTested(true);
      setTimeout(() => setJustTested(false), 1600);
    }
  }, []);

  useEffect(() => {
    if (!botStatus) return;
    if (botStatus.status === 'connected') {
      setIsOnline(true);
      setStatusText('En línea');
    } else if (botStatus.status === 'waiting_pairing') {
      setIsOnline(true);
      setStatusText('Vinculando');
    } else if (botStatus.status === 'connecting' || botStatus.status === 'pairing_device') {
      setIsOnline(true);
      setStatusText('Conectando');
    } else if (botStatus.status === 'error') {
      setIsOnline(false);
      setStatusText('Error');
    } else {
      setIsOnline(true);
      setStatusText('Listo');
    }

    if (typeof botStatus.lastLatencyMs === 'number') {
      setLatencyMs(botStatus.lastLatencyMs);
    }
  }, [botStatus]);

  useEffect(() => {
    checkLatency();
    const interval = setInterval(() => {
      checkLatency();
    }, 45000);
    return () => clearInterval(interval);
  }, [checkLatency]);

  const getLatencyColor = () => {
    if (latencyMs === null) return 'text-slate-400';
    if (latencyMs < 180) return 'text-[#2ee6a8]';
    if (latencyMs < 400) return 'text-amber-400';
    return 'text-[#ff4d6a]';
  };

  const isBotConnected = botStatus?.status === 'connected';

  return (
    <button
      type="button"
      onClick={checkLatency}
      disabled={isTesting}
      title={`Estado del servidor · Toca para medir latencia (última: ${lastChecked.toLocaleTimeString()})`}
      aria-label="Comprobar estado y latencia del servidor"
      className={`h-8 inline-flex items-center gap-2 px-3 rounded-full glass-panel border text-xs select-none transition-all hover:border-[#2ee6a8]/45 active:scale-95 disabled:opacity-70 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2ee6a8] ${className}`}
    >
      <span className="relative flex h-2 w-2 shrink-0">
        {isBotConnected ? (
          <>
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#2ee6a8] opacity-60" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-[#2ee6a8]" />
          </>
        ) : isOnline ? (
          <span className="relative inline-flex rounded-full h-2 w-2 bg-[#dceaff]" />
        ) : (
          <span className="relative inline-flex rounded-full h-2 w-2 bg-[#ff4d6a]" />
        )}
      </span>

      <span
        className={`font-semibold text-[11px] ${
          !isOnline ? 'text-[#ff4d6a]' : isBotConnected ? 'text-[#2ee6a8]' : 'text-slate-200'
        }`}
      >
        {isTesting ? 'Ping...' : statusText}
      </span>

      {latencyMs !== null && !isTesting && (
        <span className={`font-mono text-[10px] tabular-nums ${getLatencyColor()}`}>
          {latencyMs} ms
        </span>
      )}

      {justTested ? (
        <Check className="w-3 h-3 text-[#2ee6a8] shrink-0" />
      ) : (
        <RefreshCw
          className={`w-3 h-3 text-slate-400 shrink-0 ${isTesting ? 'animate-spin text-[#2ee6a8]' : ''}`}
        />
      )}
    </button>
  );
};
