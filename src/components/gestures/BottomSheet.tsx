import React, { useEffect, useRef, useState } from 'react';

interface BottomSheetProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  icon?: React.ReactNode;
  headerRight?: React.ReactNode;
  footer?: React.ReactNode;
  initialSnap?: 'half' | 'full';
  children: React.ReactNode;
}

const HALF_RATIO = 0.56;
const FULL_RATIO = 0.92;

/**
 * 01. BOTTOM SHEET
 * Slides up from the bottom with a drag handle, snaps cleanly to half or full
 * height, and closes when dragged down below the close threshold.
 */
export const BottomSheet: React.FC<BottomSheetProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  icon,
  headerRight,
  footer,
  initialSnap = 'half',
  children,
}) => {
  const [rendered, setRendered] = useState(isOpen);
  const [visible, setVisible] = useState(false);
  const [snap, setSnap] = useState<'half' | 'full'>(initialSnap);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [viewportH, setViewportH] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight : 800
  );

  const startYRef = useRef(0);
  const startTimeRef = useRef(0);
  const pointerIdRef = useRef<number | null>(null);

  useEffect(() => {
    const onResize = () => setViewportH(window.innerHeight);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (isOpen) {
      setSnap(initialSnap);
      setDragOffsetY(0);
      setRendered(true);
      const raf = requestAnimationFrame(() => {
        requestAnimationFrame(() => setVisible(true));
      });
      return () => cancelAnimationFrame(raf);
    } else {
      setVisible(false);
      const timer = setTimeout(() => setRendered(false), 260);
      return () => clearTimeout(timer);
    }
  }, [isOpen, initialSnap]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!rendered) return null;

  const halfPx = Math.max(360, Math.round(viewportH * HALF_RATIO));
  const fullPx = Math.round(viewportH * FULL_RATIO);
  const baseHeight = snap === 'full' ? fullPx : halfPx;

  // Pulling up expands height smoothly; dragging down translates sheet downward
  const computedHeight =
    isDragging && dragOffsetY < 0
      ? Math.min(fullPx, baseHeight + Math.abs(dragOffsetY))
      : baseHeight;
  const translateY = !visible
    ? '100%'
    : isDragging && dragOffsetY > 0
      ? `${dragOffsetY}px`
      : '0px';

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    pointerIdRef.current = e.pointerId;
    startYRef.current = e.clientY;
    startTimeRef.current = performance.now();
    setIsDragging(true);
    setDragOffsetY(0);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging || pointerIdRef.current !== e.pointerId) return;
    const delta = e.clientY - startYRef.current;
    setDragOffsetY(delta);
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging || pointerIdRef.current !== e.pointerId) return;
    const delta = e.clientY - startYRef.current;
    const elapsed = Math.max(16, performance.now() - startTimeRef.current);
    const velocity = delta / elapsed; // px/ms

    setIsDragging(false);
    pointerIdRef.current = null;
    setDragOffsetY(0);

    // Quick flick or large pull down closes or drops from full -> half
    if (snap === 'full') {
      if (delta > fullPx * 0.48 || (delta > 120 && velocity > 0.7)) {
        onClose();
      } else if (delta > 90 || velocity > 0.45) {
        setSnap('half');
      }
    } else {
      if (delta > 110 || velocity > 0.5) {
        onClose();
      } else if (delta < -70 || velocity < -0.45) {
        setSnap('full');
      }
    }
  };

  const backdropOpacity = !visible
    ? 0
    : isDragging && dragOffsetY > 0
      ? Math.max(0.15, 0.78 - dragOffsetY / (baseHeight * 1.15))
      : 0.78;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:px-4"
      role="dialog"
      aria-modal="true"
      aria-label={title || 'Panel inferior'}
    >
      {/* Backdrop */}
      <div
        onClick={onClose}
        className="fixed inset-0 bg-black backdrop-blur-sm transition-opacity duration-250"
        style={{ opacity: backdropOpacity }}
      />

      {/* Sheet */}
      <div
        className={`relative z-10 w-full max-w-2xl rounded-t-3xl bg-[#0b111a] border border-slate-700/70 border-b-0 shadow-[0_-20px_60px_rgba(0,0,0,0.75)] flex flex-col overflow-hidden ${
          isDragging ? '' : 'transition-[transform,height] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]'
        }`}
        style={{
          height: `${computedHeight}px`,
          maxHeight: `${fullPx}px`,
          transform: `translate3d(0, ${translateY}, 0)`,
        }}
      >
        {/* Drag handle zone */}
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          className="touch-none select-none cursor-grab active:cursor-grabbing bg-[#06090e]/75 border-b border-slate-800/80 shrink-0"
        >
          <div className="flex items-center justify-center pt-3 pb-1.5">
            <span className="w-11 h-1.5 rounded-full bg-slate-600/80" aria-hidden="true" />
          </div>

          <div className="px-5 sm:px-6 pb-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              {icon && (
                <div className="w-8 h-8 rounded-lg bg-slate-900 border border-[#dceaff]/25 flex items-center justify-center text-[#dceaff] shrink-0">
                  {icon}
                </div>
              )}
              <div className="min-w-0">
                {title && (
                  <h2 className="text-sm font-semibold text-white truncate">{title}</h2>
                )}
                {subtitle && (
                  <p className="text-[11px] text-slate-400 truncate">{subtitle}</p>
                )}
              </div>
            </div>

            <div
              className="flex items-center gap-1.5 shrink-0"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => setSnap((prev) => (prev === 'full' ? 'half' : 'full'))}
                className="px-2 py-1 rounded-lg text-[10px] font-mono text-slate-400 hover:text-[#dceaff] hover:bg-slate-800/80 transition cursor-pointer"
                title={snap === 'full' ? 'Ajustar a media altura' : 'Expandir panel'}
              >
                {snap === 'full' ? '50%' : '100%'}
              </button>
              {headerRight}
            </div>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 sm:px-6 py-5">
          {children}
        </div>

        {/* Optional Footer */}
        {footer && (
          <div className="shrink-0 px-5 sm:px-6 py-3.5 border-t border-slate-800/80 bg-[#06090e]/85">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};
