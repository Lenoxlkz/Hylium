import React, { useEffect, useRef } from 'react';

interface MomentumSliderProps {
  children: React.ReactNode;
  className?: string;
}

/**
 * 08. MOMENTUM SLIDER
 * Horizontal slider with pointer-driven inertia: when flung, it keeps moving,
 * decelerates smoothly, and snaps cleanly to the nearest item.
 */
export const MomentumSlider: React.FC<MomentumSliderProps> = ({
  children,
  className = '',
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const movedRef = useRef(false);
  const startXRef = useRef(0);
  const startScrollRef = useRef(0);
  const lastXRef = useRef(0);
  const lastTimeRef = useRef(0);
  const velocityRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  const stopMomentum = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  useEffect(() => {
    return () => stopMomentum();
  }, []);

  const snapToNearest = () => {
    const el = trackRef.current;
    if (!el) return;
    const items = Array.from(el.children) as HTMLElement[];
    if (items.length === 0) return;

    const currentScroll = el.scrollLeft;
    let closestOffset = 0;
    let minDiff = Infinity;

    for (const item of items) {
      const target = item.offsetLeft - el.offsetLeft;
      const diff = Math.abs(target - currentScroll);
      if (diff < minDiff) {
        minDiff = diff;
        closestOffset = target;
      }
    }

    el.scrollTo({
      left: Math.max(0, closestOffset),
      behavior: 'smooth',
    });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const el = trackRef.current;
    if (!el) return;
    stopMomentum();
    draggingRef.current = true;
    movedRef.current = false;
    startXRef.current = e.clientX;
    startScrollRef.current = el.scrollLeft;
    lastXRef.current = e.clientX;
    lastTimeRef.current = performance.now();
    velocityRef.current = 0;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const el = trackRef.current;
    if (!el) return;

    const dx = e.clientX - startXRef.current;
    if (Math.abs(dx) > 5) movedRef.current = true;
    el.scrollLeft = startScrollRef.current - dx;

    const now = performance.now();
    const dt = Math.max(8, now - lastTimeRef.current);
    velocityRef.current = (lastXRef.current - e.clientX) / dt; // px/ms
    lastXRef.current = e.clientX;
    lastTimeRef.current = now;
  };

  const handlePointerEnd = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;

    const el = trackRef.current;
    if (!el) return;

    let v = velocityRef.current * 16; // px per frame approx
    if (Math.abs(v) < 0.8) {
      if (movedRef.current) snapToNearest();
      return;
    }

    const step = () => {
      el.scrollLeft += v;
      v *= 0.92; // smooth exponential deceleration

      const atStart = el.scrollLeft <= 0;
      const atEnd = el.scrollLeft >= el.scrollWidth - el.clientWidth - 1;
      if (Math.abs(v) < 0.4 || atStart || atEnd) {
        rafRef.current = null;
        snapToNearest();
        return;
      }
      rafRef.current = requestAnimationFrame(step);
    };

    rafRef.current = requestAnimationFrame(step);
  };

  return (
    <div
      ref={trackRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onPointerLeave={handlePointerEnd}
      onClickCapture={(e) => {
        if (movedRef.current) {
          e.preventDefault();
          e.stopPropagation();
          movedRef.current = false;
        }
      }}
      className={`w-full max-w-full min-w-0 flex items-center overflow-x-auto no-scrollbar select-none cursor-grab active:cursor-grabbing touch-pan-x ${className}`}
    >
      {children}
    </div>
  );
};
