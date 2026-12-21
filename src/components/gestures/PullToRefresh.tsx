import React, { useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';

interface PullToRefreshProps {
  onRefresh: () => void | Promise<void>;
  threshold?: number;
  className?: string;
  children: React.ReactNode;
}

/**
 * 03. PULL TO REFRESH
 * Dragging down while scrolled to the top reveals a spinner rotating with
 * the pull distance; releasing past 70 px triggers `onRefresh()`.
 */
export const PullToRefresh: React.FC<PullToRefreshProps> = ({
  onRefresh,
  threshold = 70,
  className = '',
  children,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const startYRef = useRef(0);
  const activeRef = useRef(false);

  const [pullDist, setPullDist] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (refreshing) return;
    const el = containerRef.current;
    if (!el || el.scrollTop > 0) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    startYRef.current = e.clientY;
    activeRef.current = true;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!activeRef.current || refreshing) return;
    const el = containerRef.current;
    if (!el || el.scrollTop > 0) {
      activeRef.current = false;
      setPullDist(0);
      return;
    }

    const dy = e.clientY - startYRef.current;
    if (dy <= 0) {
      setPullDist(0);
      return;
    }

    // Damped resistance for tactile pull feel
    const damped = Math.min(115, dy * 0.62);
    setPullDist(damped);
  };

  const handlePointerEnd = async () => {
    if (!activeRef.current) return;
    activeRef.current = false;

    if (pullDist >= threshold && !refreshing) {
      setRefreshing(true);
      setPullDist(54);
      try {
        await onRefresh();
      } finally {
        setTimeout(() => {
          setRefreshing(false);
          setPullDist(0);
        }, 380);
      }
    } else {
      setPullDist(0);
    }
  };

  const progress = Math.min(1, pullDist / threshold);
  const rotation = pullDist * 4.2;

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onPointerLeave={handlePointerEnd}
      className={`relative overflow-y-auto overscroll-contain ${className}`}
    >
      {/* Pull indicator bar */}
      <div
        className={`flex items-center justify-center overflow-hidden pointer-events-none ${
          activeRef.current ? '' : 'transition-[height,opacity] duration-250 ease-out'
        }`}
        style={{
          height: `${pullDist}px`,
          opacity: refreshing ? 1 : Math.min(1, progress * 1.15),
        }}
        aria-live="polite"
      >
        <div className="flex items-center gap-2 text-[11px] font-mono text-slate-300">
          <RefreshCw
            className={`w-4 h-4 text-[#2ee6a8] ${refreshing ? 'animate-spin' : ''}`}
            style={
              refreshing
                ? undefined
                : { transform: `rotate(${rotation}deg)` }
            }
          />
          <span>
            {refreshing
              ? 'Actualizando...'
              : pullDist >= threshold
                ? 'Suelta para recargar'
                : 'Desliza para recargar'}
          </span>
        </div>
      </div>

      {children}
    </div>
  );
};
