import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';

interface PullToRefreshProps {
  onRefresh: () => void | Promise<void>;
  threshold?: number;
  className?: string;
  children: React.ReactNode;
}

/**
 * 03. PULL TO REFRESH (blocks native browser pull-to-refresh)
 * Attaches a non-passive `touchmove` listener so downward drags while
 * scrolled to the top cancel the browser's default reload gesture and hand
 * full control to our rotating spinner.
 */
export const PullToRefresh: React.FC<PullToRefreshProps> = ({
  onRefresh,
  threshold = 70,
  className = '',
  children,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const startYRef = useRef(0);
  const pullingRef = useRef(false);
  const pullDistRef = useRef(0);
  const refreshingRef = useRef(false);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const [pullDist, setPullDist] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const commitRelease = async () => {
    if (!pullingRef.current) return;
    pullingRef.current = false;
    const dist = pullDistRef.current;

    if (dist >= threshold && !refreshingRef.current) {
      refreshingRef.current = true;
      setRefreshing(true);
      pullDistRef.current = 54;
      setPullDist(54);
      try {
        await onRefreshRef.current();
      } finally {
        setTimeout(() => {
          refreshingRef.current = false;
          setRefreshing(false);
          pullDistRef.current = 0;
          setPullDist(0);
        }, 380);
      }
    } else {
      pullDistRef.current = 0;
      setPullDist(0);
    }
  };

  // Non-passive touch listeners genuinely block native browser pull-to-refresh
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onTouchStart = (e: TouchEvent) => {
      if (refreshingRef.current || e.touches.length !== 1) return;
      if (el.scrollTop <= 0) {
        startYRef.current = e.touches[0].clientY;
        pullingRef.current = true;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!pullingRef.current || refreshingRef.current) return;
      const dy = e.touches[0].clientY - startYRef.current;

      if (el.scrollTop > 0) {
        pullingRef.current = false;
        pullDistRef.current = 0;
        setPullDist(0);
        return;
      }

      if (dy > 0) {
        // Crucial: prevent Chrome/Safari native pull-to-refresh
        if (e.cancelable) e.preventDefault();
        const damped = Math.min(118, dy * 0.62);
        pullDistRef.current = damped;
        setPullDist(damped);
      } else {
        pullDistRef.current = 0;
        setPullDist(0);
      }
    };

    const onTouchEnd = () => {
      void commitRelease();
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [threshold]);

  // Also support desktop mouse drag cleanly
  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || refreshingRef.current) return;
    const el = containerRef.current;
    if (!el || el.scrollTop > 0) return;
    startYRef.current = e.clientY;
    pullingRef.current = true;
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!pullingRef.current || refreshingRef.current) return;
    const el = containerRef.current;
    if (!el || el.scrollTop > 0) {
      pullingRef.current = false;
      pullDistRef.current = 0;
      setPullDist(0);
      return;
    }
    const dy = e.clientY - startYRef.current;
    if (dy <= 0) {
      pullDistRef.current = 0;
      setPullDist(0);
      return;
    }
    const damped = Math.min(118, dy * 0.62);
    pullDistRef.current = damped;
    setPullDist(damped);
  };

  const handleMouseUp = () => {
    void commitRelease();
  };

  const progress = Math.min(1, pullDist / threshold);
  const rotation = pullDist * 4.2;

  return (
    <div
      ref={containerRef}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      style={{ overscrollBehaviorY: 'contain', WebkitOverflowScrolling: 'touch' }}
      className={`relative overflow-y-auto overscroll-y-contain ${className}`}
    >
      {/* Custom rotating pull indicator */}
      <div
        className={`flex items-center justify-center overflow-hidden pointer-events-none ${
          pullingRef.current ? '' : 'transition-[height,opacity] duration-250 ease-out'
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
            style={refreshing ? undefined : { transform: `rotate(${rotation}deg)` }}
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
