import React, { useEffect, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';

interface UndoToastProps {
  message: string | null;
  onUndo: () => void;
  onDismiss: () => void;
  durationMs?: number;
}

/**
 * Floating confirmation toast paired with Swipe-to-Delete.
 */
export const UndoToast: React.FC<UndoToastProps> = ({
  message,
  onUndo,
  onDismiss,
  durationMs = 5000,
}) => {
  const [progress, setProgress] = useState(100);

  useEffect(() => {
    if (!message) return;
    setProgress(100);
    const start = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - start;
      const remaining = Math.max(0, 100 - (elapsed / durationMs) * 100);
      setProgress(remaining);
      if (elapsed < durationMs) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);

    const timer = setTimeout(() => {
      onDismiss();
    }, durationMs);

    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(timer);
    };
  }, [message, durationMs, onDismiss]);

  if (!message) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[60] w-[calc(100%-2rem)] max-w-sm rounded-2xl bg-[#111827] border border-slate-700/80 shadow-[0_18px_45px_rgba(0,0,0,0.75)] overflow-hidden"
    >
      <div className="px-4 py-3 flex items-center justify-between gap-3">
        <span className="text-xs text-slate-200 truncate">{message}</span>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onUndo}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#2ee6a8] bg-[#2ee6a8]/12 hover:bg-[#2ee6a8]/22 transition cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Deshacer</span>
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="p-1 text-slate-400 hover:text-white rounded-md transition cursor-pointer"
            aria-label="Cerrar aviso"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
      <div className="h-0.5 w-full bg-slate-800">
        <div
          className="h-full bg-[#2ee6a8]"
          style={{ width: `${progress}%` }}
        />
      </div>
    </div>
  );
};
