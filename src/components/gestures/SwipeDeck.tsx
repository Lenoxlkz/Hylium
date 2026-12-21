import React, { useRef, useState } from 'react';

export interface SwipeDeckCard {
  id: string;
  content: React.ReactNode;
}

interface SwipeDeckProps {
  cards: SwipeDeckCard[];
  activeIndex: number;
  onIndexChange: (nextIndex: number) => void;
  onComplete?: () => void;
}

/**
 * 05. SWIPE DECK
 * A stacked deck of cards where the top card follows the pointer, rotates
 * slightly, and flies off when swiped past 30% of the card width.
 */
export const SwipeDeck: React.FC<SwipeDeckProps> = ({
  cards,
  activeIndex,
  onIndexChange,
  onComplete,
}) => {
  const deckRef = useRef<HTMLDivElement>(null);
  const startXRef = useRef(0);
  const pointerIdRef = useRef<number | null>(null);

  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [flyDir, setFlyDir] = useState<-1 | 0 | 1>(0);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (flyDir !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, a, input')) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    pointerIdRef.current = e.pointerId;
    startXRef.current = e.clientX;
    setDragging(true);
    setDragX(0);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || pointerIdRef.current !== e.pointerId) return;
    setDragX(e.clientX - startXRef.current);
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || pointerIdRef.current !== e.pointerId) return;
    setDragging(false);
    pointerIdRef.current = null;

    const width = deckRef.current?.offsetWidth || 380;
    const threshold = width * 0.3;

    if (Math.abs(dragX) >= threshold) {
      const dir: -1 | 1 = dragX < 0 ? -1 : 1;
      setFlyDir(dir);
      setTimeout(() => {
        setFlyDir(0);
        setDragX(0);
        if (dir === -1) {
          // Swipe left advances to next card
          if (activeIndex < cards.length - 1) {
            onIndexChange(activeIndex + 1);
          } else if (onComplete) {
            onComplete();
          }
        } else {
          // Swipe right goes back when possible, otherwise advances
          if (activeIndex > 0) {
            onIndexChange(activeIndex - 1);
          } else if (activeIndex < cards.length - 1) {
            onIndexChange(activeIndex + 1);
          }
        }
      }, 240);
    } else {
      setDragX(0);
    }
  };

  const visibleCards = cards
    .slice(activeIndex, activeIndex + 3)
    .map((card, offset) => ({ card, offset }));

  const deckWidth = deckRef.current?.offsetWidth || 380;
  const swipeRatio = Math.min(1, Math.abs(dragX) / (deckWidth * 0.3));

  return (
    <div ref={deckRef} className="relative w-full pb-5 pt-1">
      {/* Stacked cards (back to front) */}
      <div className="relative grid">
        {[...visibleCards].reverse().map(({ card, offset }) => {
          const isTop = offset === 0;
          const baseScale = isTop ? 1 : offset === 1 ? 0.96 - (1 - swipeRatio) * 0.01 : 0.92;
          const baseY = isTop ? 0 : offset === 1 ? 10 : 19;
          const baseOpacity = isTop ? 1 : offset === 1 ? 0.65 + swipeRatio * 0.25 : 0.35;

          let transform = `translate3d(0, ${baseY}px, 0) scale(${baseScale})`;
          let opacity = baseOpacity;

          if (isTop) {
            if (flyDir !== 0) {
              transform = `translate3d(${flyDir * (deckWidth + 120)}px, -18px, 0) rotate(${flyDir * 16}deg)`;
              opacity = 0;
            } else {
              const rotation = dragX * 0.045;
              transform = `translate3d(${dragX}px, ${Math.abs(dragX) * 0.04}px, 0) rotate(${rotation}deg)`;
            }
          }

          return (
            <div
              key={card.id}
              onPointerDown={isTop ? handlePointerDown : undefined}
              onPointerMove={isTop ? handlePointerMove : undefined}
              onPointerUp={isTop ? handlePointerEnd : undefined}
              onPointerCancel={isTop ? handlePointerEnd : undefined}
              className={`col-start-1 row-start-1 rounded-2xl border border-slate-700/70 bg-[#0d1522] p-5 shadow-[0_18px_45px_rgba(0,0,0,0.55)] ${
                isTop
                  ? `z-30 touch-pan-y select-none ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`
                  : offset === 1
                    ? 'z-20 pointer-events-none'
                    : 'z-10 pointer-events-none'
              } ${
                isTop && dragging
                  ? ''
                  : 'transition-[transform,opacity] duration-260 ease-[cubic-bezier(0.16,1,0.3,1)]'
              }`}
              style={{
                transform,
                opacity,
                transformOrigin: '50% 85%',
              }}
            >
              {card.content}
            </div>
          );
        })}
      </div>

      {/* Subtle swipe direction hint */}
      {isNaN(dragX) ? null : (
        <div className="mt-4 flex items-center justify-center gap-2 text-[11px] font-mono text-slate-400">
          <span>{dragX > 24 && activeIndex > 0 ? '→ Paso anterior' : dragX < -24 ? '← Siguiente paso' : 'Desliza la tarjeta o usa los botones'}</span>
        </div>
      )}
    </div>
  );
};
