import React, { useEffect, useRef, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

interface BaseSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
}

/**
 * 3A. THEME REVEAL SWITCH
 * Circular radial wipe across the viewport using View Transitions API
 * (with graceful instant swap fallback on unsupported browsers).
 */
export const ThemeRevealButton: React.FC<{
  theme: 'dark' | 'light';
  onToggle: (next: 'dark' | 'light') => void;
}> = ({ theme, onToggle }) => {
  const isLight = theme === 'light';

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const next: 'dark' | 'light' = isLight ? 'dark' : 'light';
    const x = e.clientX;
    const y = e.clientY;
    const maxRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    );

    const doc = document as Document & {
      startViewTransition?: (cb: () => void) => { ready: Promise<void> };
    };

    if (
      typeof doc.startViewTransition === 'function' &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      const transition = doc.startViewTransition(() => {
        document.documentElement.setAttribute('data-theme', next);
        onToggle(next);
      });
      transition.ready
        .then(() => {
          document.documentElement.animate(
            {
              clipPath: [
                `circle(0px at ${x}px ${y}px)`,
                `circle(${maxRadius}px at ${x}px ${y}px)`,
              ],
            },
            {
              duration: 520,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              pseudoElement: '::view-transition-new(root)',
            }
          );
        })
        .catch(() => {});
    } else {
      document.documentElement.setAttribute('data-theme', next);
      onToggle(next);
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      className="relative h-8 w-8 rounded-full border border-slate-700/70 bg-slate-900/70 hover:bg-slate-800/80 text-slate-200 flex items-center justify-center transition-transform active:scale-90 cursor-pointer overflow-hidden shrink-0"
      title={isLight ? 'Cambiar a modo oscuro' : 'Cambiar a modo claro'}
      aria-label={isLight ? 'Cambiar a modo oscuro' : 'Cambiar a modo claro'}
    >
      <Sun
        className={`w-4 h-4 text-amber-500 transition-all duration-300 absolute ${
          isLight ? 'rotate-0 scale-100 opacity-100' : 'rotate-90 scale-0 opacity-0'
        }`}
      />
      <Moon
        className={`w-4 h-4 text-[#dceaff] transition-all duration-300 absolute ${
          isLight ? '-rotate-90 scale-0 opacity-0' : 'rotate-0 scale-100 opacity-100'
        }`}
      />
    </button>
  );
};

/**
 * 3B. STRETCHY KNOB SWITCH
 * Knob elongates horizontally while travelling across the track.
 */
export const StretchyKnobSwitch: React.FC<BaseSwitchProps> = ({
  checked,
  onChange,
  label,
}) => {
  const [animClass, setAnimClass] = useState('');
  const mountedRef = useRef(false);

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    setAnimClass(checked ? 'knob-stretch-on' : 'knob-stretch-off');
  }, [checked]);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative w-12 h-7 rounded-full p-1 transition-colors duration-300 cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2ee6a8] ${
        checked ? 'bg-[#2ee6a8]' : 'bg-slate-700'
      }`}
    >
      <span
        style={{
          transform: animClass ? undefined : checked ? 'translateX(20px)' : 'translateX(0)',
        }}
        className={`block w-5 h-5 rounded-full bg-white shadow-md ${animClass}`}
      />
    </button>
  );
};

/**
 * 3C. NEUMORPHIC SWITCH
 * Soft dual-shadow recessed track that adapts cleanly to Dark & Light modes.
 */
export const NeumorphicSwitch: React.FC<BaseSwitchProps> = ({
  checked,
  onChange,
  label,
}) => {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      style={{
        backgroundColor: 'var(--neu-bg)',
        boxShadow: 'var(--neu-shadow-in)',
      }}
      className="relative w-12 h-7 rounded-full p-1 cursor-pointer shrink-0 transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2ee6a8]"
    >
      <span
        style={{
          backgroundColor: checked ? 'var(--ok)' : 'var(--neu-knob)',
          boxShadow: 'var(--neu-knob-shadow)',
          transform: checked ? 'translateX(20px)' : 'translateX(0)',
        }}
        className="block w-5 h-5 rounded-full transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] flex items-center justify-center"
      >
        <span
          className={`w-1.5 h-1.5 rounded-full transition-opacity duration-200 ${
            checked ? 'bg-white/90 opacity-100' : 'bg-slate-400/50 opacity-70'
          }`}
        />
      </span>
    </button>
  );
};

/**
 * 3D. LIQUID BLOB SWITCH
 * Organic droplet morphs along the track on state toggle.
 */
export const LiquidBlobSwitch: React.FC<BaseSwitchProps> = ({
  checked,
  onChange,
  label,
}) => {
  const [animClass, setAnimClass] = useState('');
  const mountedRef = useRef(false);

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    setAnimClass(checked ? 'liquid-blob-on' : 'liquid-blob-off');
  }, [checked]);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative w-12 h-7 rounded-full p-1 cursor-pointer shrink-0 overflow-hidden transition-colors duration-350 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2ee6a8] ${
        checked ? 'bg-[#2ee6a8]/25 border border-[#2ee6a8]/60' : 'bg-slate-800/80 border border-slate-600/50'
      }`}
    >
      <span
        style={{
          transform: animClass ? undefined : checked ? 'translateX(20px)' : 'translateX(0)',
          backgroundColor: checked ? 'var(--ok)' : 'var(--ink-muted)',
        }}
        className={`block w-5 h-5 rounded-full shadow-[0_0_12px_rgba(46,230,168,0.45)] ${animClass}`}
      />
    </button>
  );
};
