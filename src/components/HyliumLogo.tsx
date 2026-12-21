import React from 'react';

interface HyliumLogoProps {
  size?: number;
  className?: string;
}

/**
 * Original geometric mark for Hylium Bot.
 * Combines a stylized "H" (Hydrogen/Helium lineage) with an open orbital arc
 * and emerald signal node representing lightweight, real-time WhatsApp automation.
 */
export const HyliumLogo: React.FC<HyliumLogoProps> = ({ size = 34, className = '' }) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label="Logotipo de Hylium Bot"
    >
      <defs>
        <linearGradient id="hylium-bg" x1="4" y1="4" x2="36" y2="36" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#132033" />
          <stop offset="55%" stopColor="#0b111a" />
          <stop offset="100%" stopColor="#061214" />
        </linearGradient>
        <linearGradient id="hylium-stroke" x1="8" y1="8" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#dceaff" />
          <stop offset="65%" stopColor="#7eeed0" />
          <stop offset="100%" stopColor="#2ee6a8" />
        </linearGradient>
        <radialGradient id="hylium-glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(28 11) rotate(135) scale(20)">
          <stop offset="0%" stopColor="#2ee6a8" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#2ee6a8" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Base squircle */}
      <rect x="1.5" y="1.5" width="37" height="37" rx="10.5" fill="url(#hylium-bg)" stroke="rgba(220,234,255,0.22)" strokeWidth="1.25" />
      <rect x="1.5" y="1.5" width="37" height="37" rx="10.5" fill="url(#hylium-glow)" />

      {/* Tilted orbital ellipse (Helium propulsion arc) */}
      <ellipse
        cx="20"
        cy="20"
        rx="14.5"
        ry="7.5"
        transform="rotate(-28 20 20)"
        stroke="url(#hylium-stroke)"
        strokeWidth="1.15"
        strokeDasharray="34 8 10 8"
        strokeLinecap="round"
        opacity="0.72"
      />

      {/* Precision stylized H monogram */}
      <path
        d="M14 11.5V28.5M26 11.5V28.5"
        stroke="#dceaff"
        strokeWidth="2.8"
        strokeLinecap="round"
      />
      <path
        d="M14 20.5C16.8 18.2 23.2 22.8 26 20.5"
        stroke="#2ee6a8"
        strokeWidth="2.6"
        strokeLinecap="round"
      />

      {/* Dual atomic nodes (Hydrogen + Helium) */}
      <circle cx="31.2" cy="13.2" r="2.2" fill="#2ee6a8" />
      <circle cx="8.8" cy="26.8" r="1.5" fill="#dceaff" opacity="0.9" />
    </svg>
  );
};
