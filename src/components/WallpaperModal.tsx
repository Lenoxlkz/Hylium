import React, { useState, useEffect } from 'react';
import {
  X,
  Image as ImageIcon,
  Check,
  Trash2,
  RotateCcw,
  Sparkles,
  Maximize2,
  SlidersHorizontal,
} from 'lucide-react';
import { BottomSheet } from './gestures/BottomSheet';
import { FullscreenViewer } from './gestures/FullscreenViewer';

export type BackgroundFormat = '9:16';

export interface GlassAppearance {
  glassBlur: number;
  glassOpacity: number;
  bgBlur: number;
  bgDim: number;
}

export const DEFAULT_GLASS: GlassAppearance = {
  glassBlur: 16,
  glassOpacity: 76,
  bgBlur: 0,
  bgDim: 30,
};

interface WallpaperModalProps {
  isOpen: boolean;
  onClose: () => void;
  rawBgUrl: string;
  currentBgUrl: string;
  currentFormat?: BackgroundFormat;
  appearance: GlassAppearance;
  onAppearanceChange: (next: GlassAppearance) => void;
  onSaveBg: (rawUrl: string, resolvedUrl: string, format: BackgroundFormat) => void;
  onRemoveBg: () => void;
}

export const WallpaperModal: React.FC<WallpaperModalProps> = ({
  isOpen,
  onClose,
  rawBgUrl,
  currentBgUrl,
  appearance,
  onAppearanceChange,
  onSaveBg,
  onRemoveBg,
}) => {
  const [inputUrl, setInputUrl] = useState(rawBgUrl || currentBgUrl);
  const [resolvedUrl, setResolvedUrl] = useState(currentBgUrl);
  const [isResolving, setIsResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setInputUrl(rawBgUrl || currentBgUrl || '');
      setResolvedUrl(currentBgUrl || '');
      setResolveError(null);
      setViewerOpen(false);
    }
  }, [isOpen, rawBgUrl, currentBgUrl]);

  useEffect(() => {
    if (!inputUrl) {
      setResolvedUrl('');
      setResolveError(null);
      setIsResolving(false);
      return;
    }

    const trimmed = inputUrl.trim();
    if (trimmed.includes('pin.it') || trimmed.includes('pinterest.')) {
      setIsResolving(true);
      setResolveError(null);
      const controller = new AbortController();
      const timer = setTimeout(async () => {
        try {
          const res = await fetch(`/api/wallpaper/resolve?url=${encodeURIComponent(trimmed)}`, {
            signal: controller.signal,
          });
          const data = await res.json();
          if (data.success && data.imageUrl) {
            setResolvedUrl(data.imageUrl);
          } else {
            setResolveError(data.error || 'No se pudo extraer la imagen del enlace.');
          }
        } catch (err: any) {
          if (err.name !== 'AbortError') {
            setResolveError('Error al procesar el enlace de Pinterest.');
          }
        } finally {
          setIsResolving(false);
        }
      }, 300);

      return () => {
        clearTimeout(timer);
        controller.abort();
      };
    } else {
      setResolvedUrl(trimmed);
      setResolveError(null);
      setIsResolving(false);
    }
  }, [inputUrl]);

  const handleApply = () => {
    if (!inputUrl.trim() && !resolvedUrl) {
      onRemoveBg();
      onClose();
      return;
    }
    onSaveBg(inputUrl.trim(), resolvedUrl || inputUrl.trim(), '9:16');
    onClose();
  };

  const handleRemove = () => {
    setInputUrl('');
    setResolvedUrl('');
    onRemoveBg();
    onClose();
  };

  return (
    <>
      <BottomSheet
        isOpen={isOpen}
        onClose={onClose}
        initialSnap="full"
        title="Fondo y transparencias"
        subtitle="Personaliza el desenfoque, opacidad y fondo 9:16"
        icon={<ImageIcon className="w-4 h-4" />}
        headerRight={
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
            aria-label="Cerrar panel de fondo"
          >
            <X className="w-4 h-4" />
          </button>
        }
        footer={
          <div className="flex items-center justify-between gap-2">
            {currentBgUrl ? (
              <button
                type="button"
                onClick={handleRemove}
                className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-[#ff4d6a] transition cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Quitar fondo</span>
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 text-xs font-medium text-slate-400 hover:text-white transition cursor-pointer"
              >
                Cerrar
              </button>
              <button
                type="button"
                onClick={handleApply}
                disabled={isResolving || (!inputUrl.trim() && !resolvedUrl)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#2ee6a8] text-[#06090e] hover:opacity-90 disabled:opacity-50 transition active:scale-95 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Aplicar fondo</span>
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-5">
          {/* Live Blur & Transparency Controls */}
          <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800/80 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#2ee6a8]" />
                <span>Desenfoque y transparencia en vivo</span>
              </div>
              <button
                type="button"
                onClick={() => onAppearanceChange(DEFAULT_GLASS)}
                className="text-[11px] font-mono text-slate-400 hover:text-[#2ee6a8] transition cursor-pointer"
              >
                Restablecer
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="space-y-1.5 block">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-300">Blur de tarjetas</span>
                  <span className="font-mono text-[#2ee6a8] tabular-nums">{appearance.glassBlur} px</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={28}
                  value={appearance.glassBlur}
                  onChange={(e) =>
                    onAppearanceChange({ ...appearance, glassBlur: Number(e.target.value) })
                  }
                  className="w-full accent-[#2ee6a8] cursor-pointer"
                />
              </label>

              <label className="space-y-1.5 block">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-300">Opacidad de paneles</span>
                  <span className="font-mono text-[#2ee6a8] tabular-nums">{appearance.glassOpacity}%</span>
                </div>
                <input
                  type="range"
                  min={35}
                  max={96}
                  value={appearance.glassOpacity}
                  onChange={(e) =>
                    onAppearanceChange({ ...appearance, glassOpacity: Number(e.target.value) })
                  }
                  className="w-full accent-[#2ee6a8] cursor-pointer"
                />
              </label>

              <label className="space-y-1.5 block">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-300">Desenfoque del fondo</span>
                  <span className="font-mono text-[#dceaff] tabular-nums">{appearance.bgBlur} px</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={24}
                  value={appearance.bgBlur}
                  onChange={(e) =>
                    onAppearanceChange({ ...appearance, bgBlur: Number(e.target.value) })
                  }
                  className="w-full accent-[#2ee6a8] cursor-pointer"
                />
              </label>

              <label className="space-y-1.5 block">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-300">Velo / contraste fondo</span>
                  <span className="font-mono text-[#dceaff] tabular-nums">{appearance.bgDim}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={75}
                  value={appearance.bgDim}
                  onChange={(e) =>
                    onAppearanceChange({ ...appearance, bgDim: Number(e.target.value) })
                  }
                  className="w-full accent-[#2ee6a8] cursor-pointer"
                />
              </label>
            </div>
          </div>

          {/* URL Input */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-medium text-slate-300">
                Enlace de imagen o Pinterest (pin.it):
              </label>
              <span className="text-[11px] font-mono text-[#2ee6a8]">9:16 vertical</span>
            </div>

            <input
              type="url"
              value={inputUrl}
              onChange={(e) => setInputUrl(e.target.value)}
              placeholder="https://pin.it/1J6gL8KK8 o https://i.pinimg.com/..."
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#2ee6a8] font-mono"
            />
          </div>

          {isResolving && (
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-center gap-2 text-xs text-[#dceaff]">
              <RotateCcw className="w-4 h-4 animate-spin text-[#dceaff]" />
              <span>Extrayendo imagen desde Pinterest...</span>
            </div>
          )}

          {resolveError && (
            <div className="p-3 rounded-xl bg-red-950/40 border border-[#ff4d6a]/40 text-xs text-[#ff4d6a]">
              {resolveError}
            </div>
          )}

          {resolvedUrl && !isResolving && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                <span>Vista previa (toca para ampliar)</span>
                <button
                  type="button"
                  onClick={() => setViewerOpen(true)}
                  className="inline-flex items-center gap-1 text-[#2ee6a8] hover:underline cursor-pointer"
                >
                  <Maximize2 className="w-3 h-3" />
                  <span>Pantalla completa</span>
                </button>
              </div>

              <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-center min-h-[168px]">
                <button
                  type="button"
                  onClick={() => setViewerOpen(true)}
                  className="group relative rounded-xl overflow-hidden border border-slate-700 hover:border-[#2ee6a8]/60 shadow-xl w-32 aspect-[9/16] transition cursor-pointer"
                  aria-label="Abrir vista previa en pantalla completa"
                >
                  <img
                    src={resolvedUrl}
                    alt="Vista previa del fondo"
                    style={{ filter: appearance.bgBlur > 0 ? `blur(${Math.min(10, appearance.bgBlur / 2)}px)` : undefined }}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    onError={() => setResolveError('No se pudo renderizar la imagen.')}
                  />
                  <div
                    className="absolute inset-0 transition flex items-end justify-center pb-2"
                    style={{ backgroundColor: `rgba(0,0,0,${appearance.bgDim / 100})` }}
                  >
                    <span className="text-[10px] font-mono text-white/95 bg-black/60 px-2 py-0.5 rounded-full">
                      Ampliar
                    </span>
                  </div>
                </button>
              </div>
            </div>
          )}

          <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800/80 text-[11px] text-slate-400 flex items-start gap-2">
            <Sparkles className="w-3.5 h-3.5 text-[#2ee6a8] shrink-0 mt-0.5" />
            <span>
              Los ajustes de desenfoque, opacidad y fondo se guardan en este navegador y se aplican en tiempo real a todo el panel.
            </span>
          </div>
        </div>
      </BottomSheet>

      <FullscreenViewer
        isOpen={viewerOpen}
        onClose={() => setViewerOpen(false)}
        imageUrl={resolvedUrl}
        alt="Vista previa del fondo"
        caption="Arrastra hacia abajo más de 120 px para cerrar"
      />
    </>
  );
};
