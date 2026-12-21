import React, { useState, useEffect } from 'react';
import {
  X,
  Image as ImageIcon,
  Check,
  Trash2,
  RotateCcw,
  Sparkles,
  Smartphone,
  Maximize2,
} from 'lucide-react';
import { BottomSheet } from './gestures/BottomSheet';
import { FullscreenViewer } from './gestures/FullscreenViewer';

export type BackgroundFormat = '9:16';

interface WallpaperModalProps {
  isOpen: boolean;
  onClose: () => void;
  rawBgUrl: string;
  currentBgUrl: string;
  currentFormat?: BackgroundFormat;
  onSaveBg: (rawUrl: string, resolvedUrl: string, format: BackgroundFormat) => void;
  onRemoveBg: () => void;
}

export const WallpaperModal: React.FC<WallpaperModalProps> = ({
  isOpen,
  onClose,
  rawBgUrl,
  currentBgUrl,
  onSaveBg,
  onRemoveBg,
}) => {
  const [inputUrl, setInputUrl] = useState(rawBgUrl || currentBgUrl);
  const [resolvedUrl, setResolvedUrl] = useState(currentBgUrl);
  const [isResolving, setIsResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);

  // Sync state when modal opens
  useEffect(() => {
    if (isOpen) {
      setInputUrl(rawBgUrl || currentBgUrl || '');
      setResolvedUrl(currentBgUrl || '');
      setResolveError(null);
      setViewerOpen(false);
    }
  }, [isOpen, rawBgUrl, currentBgUrl]);

  // When inputUrl changes, if it's a pin.it link, resolve it automatically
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
        initialSnap="half"
        title="Fondo de pantalla personalizado"
        subtitle="Formato 9:16 vertical · Arrastra la barra para ajustar"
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
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleApply}
                disabled={isResolving || (!inputUrl.trim() && !resolvedUrl)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#dceaff] text-[#06090e] hover:bg-white disabled:opacity-50 transition shadow-[0_0_12px_rgba(220,234,255,0.2)] active:scale-95 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Guardar y aplicar</span>
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-5">
          {/* URL Input */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-medium text-slate-300">
                Enlace de la imagen o de Pinterest (pin.it):
              </label>
              <span className="text-[11px] font-mono text-[#2ee6a8]">
                Soporte pin.it
              </span>
            </div>

            <input
              type="url"
              value={inputUrl}
              onChange={(e) => setInputUrl(e.target.value)}
              placeholder="https://pin.it/1J6gL8KK8 o https://i.pinimg.com/..."
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#2ee6a8] font-mono"
            />

            <p className="mt-1.5 text-[11px] text-slate-400">
              Puedes pegar enlaces cortos tipo <code className="text-[#dceaff]">https://pin.it/XXXXXX</code>. El servidor resuelve la imagen en alta calidad.
            </p>
          </div>

          {/* Formato 9:16 Indicator */}
          <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs">
            <div className="p-2 rounded-lg bg-[#2ee6a8]/10 text-[#2ee6a8] shrink-0">
              <Smartphone className="w-4 h-4" />
            </div>
            <div className="flex-1">
              <div className="font-semibold text-white">Formato 9:16 vertical</div>
              <div className="text-[11px] text-slate-400">
                Proporción optimizada para pins de Pinterest y retratos sin recortes.
              </div>
            </div>
          </div>

          {/* Resolving indicator */}
          {isResolving && (
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-center gap-2 text-xs text-[#dceaff]">
              <RotateCcw className="w-4 h-4 animate-spin text-[#dceaff]" />
              <span>Extrayendo imagen desde Pinterest...</span>
            </div>
          )}

          {/* Resolve Error */}
          {resolveError && (
            <div className="p-3 rounded-xl bg-red-950/40 border border-[#ff4d6a]/40 text-xs text-[#ff4d6a]">
              {resolveError}
            </div>
          )}

          {/* Preview Container clickable to open FullscreenViewer */}
          {resolvedUrl && !isResolving && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                <span>Previsualización 9:16</span>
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
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    onError={() => setResolveError('No se pudo renderizar la imagen.')}
                  />
                  <div className="absolute inset-0 bg-black/25 group-hover:bg-black/10 transition flex items-end justify-center pb-2">
                    <span className="text-[10px] font-mono text-white/90 bg-black/60 px-2 py-0.5 rounded-full">
                      Ampliar
                    </span>
                  </div>
                </button>
              </div>
            </div>
          )}

          {/* Persistence policy info */}
          <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800/80 text-[11px] text-slate-400 space-y-1">
            <div className="flex items-center gap-1.5 text-slate-300 font-medium">
              <Sparkles className="w-3.5 h-3.5 text-[#2ee6a8]" />
              <span>Persistencia local</span>
            </div>
            <p>
              Por defecto el panel inicia limpio. Cuando aplicas una imagen, se conserva en este navegador y se vuelve a resolver automáticamente si proviene de Pinterest.
            </p>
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
