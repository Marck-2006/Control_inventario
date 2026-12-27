import React from 'react';

interface BrandIconProps {
  className?: string;
}

export const BrandIcon: React.FC<BrandIconProps> = ({ className = 'w-8 h-8' }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 512 512"
    fill="none"
    className={className}
    aria-hidden="true"
  >
    <rect width="512" height="512" rx="112" fill="#0f172a" />
    <polygon points="256,104 392,180 256,256 120,180" fill="#38bdf8" />
    <polygon points="120,180 256,256 256,400 120,324" fill="#2563eb" />
    <polygon points="392,180 256,256 256,400 392,324" fill="#1d4ed8" />
    <path
      d="M188 142L324 218"
      stroke="#ffffff"
      strokeOpacity="0.75"
      strokeWidth="12"
      strokeLinecap="round"
    />
    <circle cx="364" cy="348" r="66" fill="#0f172a" />
    <circle cx="364" cy="348" r="54" fill="#38bdf8" />
    <path
      d="M338 349L356 367L392 330"
      stroke="#0f172a"
      strokeWidth="18"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
