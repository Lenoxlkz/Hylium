import React, { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export interface CoverflowItem {
  id: string;
  title: string;
  subtitle: string;
  meta: string;
  accent: string;
  icon: React.ReactNode;
}

interface CoverflowProps {
  items: CoverflowItem[];
  activeIndex: number;
  onActiveChange: (index: number) => void;
  onSelect?: (item: CoverflowItem) => void;
}

/**
 * 06. COVERFLOW (GPU-accelerated, overflow-safe)
 * Center item faces forward (rotateY 0deg, scale 1); side items rotate 45deg
 * in 3D and scale to 0.8, snapping smoothly to the center on drag/click/keys.
 */
export const Coverflow: React.FC<CoverflowProps> = ({
  items,
  activeIndex,
  onActiveChange,
  onSelect,
}) => {
  const startXRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);
  const [dragDelta, setDragDelta] = useState(0);

  if (items.length === 0) return null;

  const clampIndex = (idx: number) => Math.max(0, Math.min(items.length - 1, idx));

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    startXRef.current = e.clientX;
    setIsDragging(true);
    setDragDelta(0);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture error
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    setDragDelta(e.clientX - startXRef.current);
  };

  const handlePointerEnd = () => {
    if (!isDragging) return;
    setIsDragging(false);
    if (dragDelta < -48) {
      onActiveChange(clampIndex(activeIndex + 1));
    } else if (dragDelta > 48) {
      onActiveChange(clampIndex(activeIndex - 1));
    }
    setDragDelta(0);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 22) {
      e.preventDefault();
      if (e.deltaX > 0) onActiveChange(clampIndex(activeIndex + 1));
      else onActiveChange(clampIndex(activeIndex - 1));
    }
  };

  return (
    <div className="relative w-full max-w-full min-w-0 overflow-x-clip overflow-y-hidden py-2">
      <div
        className="coverflow-stage relative h-[152px] w-full max-w-full min-w-0 flex items-center justify-center touch-pan-y select-none cursor-grab active:cursor-grabbing overflow-hidden"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onWheel={handleWheel}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') onActiveChange(clampIndex(activeIndex + 1));
          if (e.key === 'ArrowLeft') onActiveChange(clampIndex(activeIndex - 1));
          if (e.key === 'Enter' && onSelect) onSelect(items[activeIndex]);
        }}
        role="region"
        aria-label="Plataformas de descarga"
      >
        {items.map((item, idx) => {
          const offset = idx - activeIndex;
          const abs = Math.abs(offset);
          if (abs > 3) return null;

          const isCenter = offset === 0;
          const dragShift = isDragging ? dragDelta * 0.25 : 0;
          const translateX = offset * 118 + Math.sign(offset) * (abs > 1 ? 8 : 0) + dragShift;
          const translateZ = isCenter ? 36 : -88 - (abs - 1) * 42;
          const rotateY = isCenter ? 0 : offset < 0 ? 45 : -45;
          const scale = isCenter ? 1 : abs === 1 ? 0.8 : 0.68;
          const opacity = isCenter ? 1 : abs === 1 ? 0.82 : 0.36;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (isCenter) {
                  onSelect?.(item);
                } else {
                  onActiveChange(idx);
                }
              }}
              className={`absolute w-[172px] sm:w-[196px] h-[128px] rounded-2xl p-4 text-left flex flex-col justify-between border cursor-pointer will-change-[transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2ee6a8] ${
                isDragging
                  ? ''
                  : 'transition-[transform,opacity] duration-350 ease-[cubic-bezier(0.22,1,0.36,1)]'
              } ${
                isCenter
                  ? 'bg-[#0e1726] border-[#dceaff]/35 shadow-[0_18px_38px_rgba(0,0,0,0.55)]'
                  : 'bg-[#0a1019]/90 border-slate-800/80 shadow-[0_10px_24px_rgba(0,0,0,0.35)]'
              }`}
              style={{
                transform: `translate3d(${translateX}px, 0, ${translateZ}px) rotateY(${rotateY}deg) scale(${scale})`,
                opacity,
                zIndex: 20 - abs,
                backfaceVisibility: 'hidden',
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div
                  className="w-9 h-9 rounded-xl flex items-center justify-center border border-white/10 shrink-0"
                  style={{ backgroundColor: `${item.accent}1a`, color: item.accent }}
                >
                  {item.icon}
                </div>
                <span className="font-mono text-[10px] text-slate-400">{item.meta}</span>
              </div>

              <div className="min-w-0">
                <div className="text-sm font-semibold text-white leading-tight truncate">{item.title}</div>
                <div className="text-[11px] text-slate-400 mt-0.5 truncate">{item.subtitle}</div>
              </div>
            </button>
          );
        })}

        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onActiveChange(clampIndex(activeIndex - 1))}
          disabled={activeIndex === 0}
          className="hidden sm:flex absolute left-1 z-30 w-8 h-8 rounded-full bg-slate-950/85 border border-slate-700/70 text-slate-300 hover:text-white disabled:opacity-25 items-center justify-center transition cursor-pointer"
          aria-label="Plataforma anterior"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onActiveChange(clampIndex(activeIndex + 1))}
          disabled={activeIndex === items.length - 1}
          className="hidden sm:flex absolute right-1 z-30 w-8 h-8 rounded-full bg-slate-950/85 border border-slate-700/70 text-slate-300 hover:text-white disabled:opacity-25 items-center justify-center transition cursor-pointer"
          aria-label="Siguiente plataforma"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      <div className="flex items-center justify-center gap-1.5 mt-1">
        {items.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onActiveChange(idx)}
            aria-label={`Ver ${item.title}`}
            className={`h-1.5 rounded-full transition-all cursor-pointer ${
              idx === activeIndex ? 'w-5 bg-[#2ee6a8]' : 'w-1.5 bg-slate-700 hover:bg-slate-500'
            }`}
          />
        ))}
      </div>
    </div>
  );
};
