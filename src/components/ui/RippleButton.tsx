import React, { useState } from 'react';

interface RippleWave {
  id: number;
  x: number;
  y: number;
  size: number;
}

interface RippleSurfaceProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
}

/**
 * 4B. RIPPLE REVEAL
 * Emits an expanding radial ink ripple from the exact click/tap origin.
 */
export const RippleSurface: React.FC<RippleSurfaceProps> = ({
  children,
  className = '',
  onClick,
  ...rest
}) => {
  const [ripples, setRipples] = useState<RippleWave[]>([]);

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height);
    const wave: RippleWave = {
      id: Date.now() + Math.random(),
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      size,
    };
    setRipples((prev) => [...prev.slice(-2), wave]);
    setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== wave.id));
    }, 600);
    onClick?.(e);
  };

  return (
    <div
      {...rest}
      onClick={handleClick}
      className={`relative overflow-hidden ${className}`}
    >
      {children}
      {ripples.map((r) => (
        <span
          key={r.id}
          aria-hidden="true"
          className="ripple-wave"
          style={{
            left: r.x,
            top: r.y,
            width: r.size,
            height: r.size,
          }}
        />
      ))}
    </div>
  );
};
