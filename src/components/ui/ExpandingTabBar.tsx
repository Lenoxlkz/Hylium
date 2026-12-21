import React from 'react';

export interface ExpandingTabItem<T extends string> {
  id: T;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

interface ExpandingTabBarProps<T extends string> {
  items: ExpandingTabItem<T>[];
  activeId: T;
  onChange: (id: T) => void;
  className?: string;
}

/**
 * 1 & 2. TAB BAR + LABEL TAB EXPAND EFFECT
 * Inactive tabs stay compact (icon only); the active tab smoothly expands
 * horizontally to reveal its label with spring easing.
 */
export function ExpandingTabBar<T extends string>({
  items,
  activeId,
  onChange,
  className = '',
}: ExpandingTabBarProps<T>) {
  return (
    <nav
      aria-label="Navegación principal"
      className={`inline-flex items-center gap-1 p-1 rounded-full glass-panel border shadow-lg ${className}`}
    >
      {items.map((item) => {
        const Icon = item.icon;
        const active = item.id === activeId;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onChange(item.id)}
            aria-label={item.label}
            aria-current={active ? 'page' : undefined}
            title={item.label}
            className={`relative h-9 rounded-full inline-flex items-center justify-center px-3 transition-all duration-350 ease-[cubic-bezier(0.22,1,0.36,1)] cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2ee6a8] ${
              active
                ? 'bg-[#2ee6a8]/18 text-[#2ee6a8] border border-[#2ee6a8]/35 font-semibold gap-2 px-4'
                : 'text-slate-400 hover:text-white border border-transparent gap-0 hover:bg-slate-800/40'
            }`}
          >
            <Icon className="w-4 h-4 shrink-0" />
            <span
              className={`text-xs whitespace-nowrap overflow-hidden transition-all duration-350 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                active ? 'max-w-[96px] opacity-100' : 'max-w-0 opacity-0'
              }`}
            >
              {item.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
