import React, { useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';

interface SwipeToDeleteRowProps {
  enabled?: boolean;
  onDelete: () => void;
  deleteLabel?: string;
  children: React.ReactNode;
}

/**
 * 02. SWIPE TO DELETE
 * Drag left to reveal a red Delete action; dragging past 50% of the row width
 * collapses the item and triggers `onDelete` (paired with an Undo toast).
 */
export const SwipeToDeleteRow: React.FC<SwipeToDeleteRowProps> = ({
  enabled = true,
  onDelete,
  deleteLabel = 'Eliminar',
  children,
}) => {
  const rowRef = useRef<HTMLDivElement>(null);
  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const pointerIdRef = useRef<number | null>(null);
  const axisRef = useRef<'none' | 'x' | 'y'>('none');

  const [offsetX, setOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [collapsing, setCollapsing] = useState(false);
  const [revealed, setRevealed] = useState(false);

  if (!enabled) {
    return <>{children}</>;
  }

  const triggerCollapseAndDelete = () => {
    setCollapsing(true);
    setOffsetX(-(rowRef.current?.offsetWidth || 420));
    setTimeout(() => {
      onDelete();
    }, 240);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (collapsing) return;
    const target = e.target as HTMLElement;
    // Do not hijack clicks on interactive buttons, switches, or inputs inside the row
    if (target.closest('button, a, input, select, textarea, [role="switch"]')) {
      return;
    }
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    pointerIdRef.current = e.pointerId;
    startXRef.current = e.clientX - (revealed ? -92 : 0);
    startYRef.current = e.clientY;
    axisRef.current = 'none';
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging || pointerIdRef.current !== e.pointerId || collapsing) return;
    const rawDx = e.clientX - startXRef.current;
    const rawDy = e.clientY - startYRef.current;

    if (axisRef.current === 'none') {
      if (Math.abs(rawDx) > 8 || Math.abs(rawDy) > 8) {
        axisRef.current = Math.abs(rawDx) > Math.abs(rawDy) ? 'x' : 'y';
        if (axisRef.current === 'x') {
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Ignore capture errors on synthetic events
          }
        } else {
          setIsDragging(false);
          pointerIdRef.current = null;
          return;
        }
      } else {
        return;
      }
    }

    if (axisRef.current === 'x') {
      const clamped = Math.min(0, rawDx);
      setOffsetX(clamped);
    }
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging || pointerIdRef.current !== e.pointerId) return;
    setIsDragging(false);
    pointerIdRef.current = null;

    if (axisRef.current !== 'x') {
      axisRef.current = 'none';
      return;
    }
    axisRef.current = 'none';

    const width = rowRef.current?.offsetWidth || 320;
    const progress = Math.abs(offsetX) / width;

    if (progress >= 0.5) {
      triggerCollapseAndDelete();
    } else if (offsetX < -52) {
      setRevealed(true);
      setOffsetX(-92);
    } else {
      setRevealed(false);
      setOffsetX(0);
    }
  };

  const width = rowRef.current?.offsetWidth || 360;
  const pastHalf = Math.abs(offsetX) / width >= 0.5;

  return (
    <div
      ref={rowRef}
      className={`relative overflow-hidden transition-[max-height,opacity] duration-250 ${
        collapsing ? 'max-h-0 opacity-0' : 'max-h-[240px] opacity-100'
      }`}
    >
      {/* Revealed red Delete action backdrop */}
      <div
        className={`absolute inset-y-0 right-0 flex items-center justify-end pr-4 transition-colors duration-150 ${
          pastHalf ? 'bg-[#ff4d6a]' : 'bg-[#ff4d6a]/85'
        }`}
        style={{ width: offsetX < 0 ? `${Math.max(96, Math.abs(offsetX) + 8)}px` : '0px' }}
      >
        <button
          type="button"
          onClick={triggerCollapseAndDelete}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-white whitespace-nowrap cursor-pointer px-2 py-2"
          aria-label={deleteLabel}
        >
          <Trash2 className="w-4 h-4 shrink-0" />
          <span className={pastHalf ? 'scale-105 transition-transform' : 'transition-transform'}>
            {pastHalf ? 'Soltar' : deleteLabel}
          </span>
        </button>
      </div>

      {/* Foreground draggable row */}
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        className={`relative bg-[var(--surface)] touch-pan-y select-none ${
          isDragging ? '' : 'transition-transform duration-250 ease-[cubic-bezier(0.16,1,0.3,1)]'
        }`}
        style={{ transform: `translate3d(${offsetX}px, 0, 0)` }}
      >
        {children}
      </div>
    </div>
  );
};
