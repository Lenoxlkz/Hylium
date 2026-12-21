import React, { useEffect, useRef, useState } from 'react';
import { X, ChevronDown } from 'lucide-react';

interface FullscreenViewerProps {
  isOpen: boolean;
  onClose: () => void;
  imageUrl: string;
  alt?: string;
  caption?: string;
  dismissThreshold?: number;
}

/**
 * 04. SWIPE DOWN TO DISMISS
 * Full-screen image viewer that follows the finger downward, fades the
 * background proportionally, and dismisses when dragged past 120 px.
 */
export const FullscreenViewer: React.FC<FullscreenViewerProps> = ({
  isOpen,
  onClose,
  imageUrl,
  alt = 'Vista completa',
  caption,
  dismissThreshold = 120,
}) => {
  const [offsetY, setOffsetY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startYRef = useRef(0);
  const pointerIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setOffsetY(0);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !imageUrl) return null;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    pointerIdRef.current = e.pointerId;
    startYRef.current = e.clientY;
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || pointerIdRef.current !== e.pointerId) return;
    const dy = e.clientY - startYRef.current;
    setOffsetY(Math.max(0, dy));
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || pointerIdRef.current !== e.pointerId) return;
    const dy = e.clientY - startYRef.current;
    setDragging(false);
    pointerIdRef.current = null;

    if (dy >= dismissThreshold) {
      setOffsetY(window.innerHeight * 0.6);
      setTimeout(() => {
        onClose();
        setOffsetY(0);
      }, 150);
    } else {
      setOffsetY(0);
    }
  };

  const fade = Math.max(0.08, 1 - offsetY / 320);
  const scale = Math.max(0.84, 1 - offsetY / 1100);

  return (
    <div
      className="fixed inset-0 z-[70] flex flex-col items-center justify-center touch-none select-none"
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
    >
      {/* Fading Backdrop */}
      <div
        className={`fixed inset-0 bg-[#04070b] ${
          dragging ? '' : 'transition-opacity duration-250'
        }`}
        style={{ opacity: fade * 0.96 }}
      />

      {/* Top Controls */}
      <div
        className="fixed top-4 inset-x-4 z-10 flex items-center justify-between max-w-4xl mx-auto"
        style={{ opacity: fade }}
      >
        <div className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-300 bg-black/50 px-3 py-1.5 rounded-full border border-slate-700/60">
          <ChevronDown className="w-3.5 h-3.5 text-[#2ee6a8]" />
          <span>{offsetY >= dismissThreshold ? 'Suelta para cerrar' : 'Arrastra hacia abajo'}</span>
        </div>

        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onClose}
          className="w-10 h-10 rounded-full bg-black/60 border border-slate-700/70 text-slate-200 hover:text-white flex items-center justify-center transition cursor-pointer"
          aria-label="Cerrar vista completa"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Draggable Image Frame */}
      <div
        className={`relative z-10 flex flex-col items-center gap-3 px-4 max-h-[82vh] max-w-[92vw] ${
          dragging ? '' : 'transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]'
        }`}
        style={{
          transform: `translate3d(0, ${offsetY}px, 0) scale(${scale})`,
        }}
      >
        <img
          src={imageUrl}
          alt={alt}
          draggable={false}
          className="max-h-[76vh] max-w-[92vw] object-contain rounded-2xl border border-slate-700/60 shadow-[0_30px_80px_rgba(0,0,0,0.8)]"
        />
        {caption && (
          <p className="text-xs text-slate-300 text-center max-w-md" style={{ opacity: fade }}>
            {caption}
          </p>
        )}
      </div>
    </div>
  );
};
