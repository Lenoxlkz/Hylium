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
 * 06. COVERFLOW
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
  const draggingRef = useRef(false);
  const [dragDelta, setDragDelta] = useState(0);

  if (items.length === 0) return null;

  const clampIndex = (idx: number) => Math.max(0, Math.min(items.length - 1, idx));

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    startXRef.current = e.clientX;
    draggingRef.current = true;
    setDragDelta(0);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    setDragDelta(e.clientX - startXRef.current);
  };

  const handlePointerEnd = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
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
    <div className="relative w-full overflow-hidden py-2">
      <div
        className="coverflow-stage relative h-[156px] w-full flex items-center justify-center touch-pan-y select-none cursor-grab active:cursor-grabbing"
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
          const dragShift = draggingRef.current ? dragDelta * 0.25 : 0;
          const translateX = offset * 126 + Math.sign(offset) * (abs > 1 ? 10 : 0) + dragShift;
          const translateZ = isCenter ? 40 : -90 - (abs - 1) * 45;
          const rotateY = isCenter ? 0 : offset < 0 ? 45 : -45;
          const scale = isCenter ? 1 : abs === 1 ? 0.8 : 0.68;
          const opacity = isCenter ? 1 : abs === 1 ? 0.82 : 0.38;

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
              className={`absolute w-[184px] sm:w-[200px] h-[132px] rounded-2xl p-4 text-left flex flex-col justify-between border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2ee6a8] ${
                draggingRef.current
                  ? ''
                  : 'transition-[transform,opacity,border-color,box-shadow] duration-350 ease-[cubic-bezier(0.16,1,0.3,1)]'
              } ${
                isCenter
                  ? 'bg-[#0e1726] border-[#dceaff]/35 shadow-[0_20px_44px_rgba(0,0,0,0.65)]'
                  : 'bg-[#0a1019]/90 border-slate-800/80 shadow-[0_12px_28px_rgba(0,0,0,0.45)]'
              }`}
              style={{
                transform: `translate3d(${translateX}px, 0, ${translateZ}px) rotateY(${rotateY}deg) scale(${scale})`,
                opacity,
                zIndex: 20 - abs,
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

              <div>
                <div className="text-sm font-semibold text-white leading-tight">{item.title}</div>
                <div className="text-[11px] text-slate-400 mt-0.5 truncate">{item.subtitle}</div>
              </div>
            </button>
          );
        })}

        {/* Prev / Next arrows */}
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

      {/* Indicator dots */}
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
