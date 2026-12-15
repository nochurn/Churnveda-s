import React from 'react';

interface BrandLogoProps {
  providerId: string;
  className?: string;
}

export const AnalyticsBrandLogo: React.FC<BrandLogoProps> = ({ providerId, className = 'w-6 h-6' }) => {
  switch (providerId) {
    case 'posthog':
      return (
        <svg viewBox="0 0 32 32" className={className} fill="none" aria-label="PostHog logo">
          <rect width="32" height="32" rx="7" fill="#1D1F27" />
          <path
            d="M7 20.5C7 14.5 11.2 10 16.5 10C21.8 10 25 13.8 25 19.5V22H21.5L19.5 19.5L17 22H13.5L11.5 19.5L9.5 22H7V20.5Z"
            fill="#F9BD2B"
          />
          <circle cx="13" cy="15.5" r="1.4" fill="#1D1F27" />
          <circle cx="19.5" cy="15.5" r="1.4" fill="#1D1F27" />
          <path d="M16 7.5L17.5 10.5H14.5L16 7.5Z" fill="#F54E00" />
          <path d="M21.5 8.5L22 11.8L19.2 10.2L21.5 8.5Z" fill="#1D4AFF" />
        </svg>
      );

    case 'mixpanel':
      return (
        <svg viewBox="0 0 32 32" className={className} fill="none" aria-label="Mixpanel logo">
          <rect width="32" height="32" rx="7" fill="#4F44E0" />
          <circle cx="9.5" cy="16" r="3" fill="#FFFFFF" />
          <circle cx="17" cy="16" r="2.2" fill="#FFFFFF" fillOpacity="0.88" />
          <circle cx="23.2" cy="16" r="1.6" fill="#FFFFFF" fillOpacity="0.72" />
        </svg>
      );

    case 'amplitude':
      return (
        <svg viewBox="0 0 32 32" className={className} fill="none" aria-label="Amplitude logo">
          <rect width="32" height="32" rx="7" fill="#007BFF" />
          <circle cx="16" cy="16" r="10" stroke="#FFFFFF" strokeWidth="1.6" strokeOpacity="0.35" />
          <path
            d="M8.5 17.5H11.5L13.6 11.5L16.3 21.5L18.8 14L20.6 17.5H23.5"
            stroke="#FFFFFF"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'ga4':
      return (
        <svg viewBox="0 0 32 32" className={className} fill="none" aria-label="Google Analytics 4 logo">
          <rect width="32" height="32" rx="7" fill="#FFF7ED" />
          <rect x="20.5" y="7" width="4.5" height="18" rx="2.25" fill="#F9AB00" />
          <rect x="13.75" y="13" width="4.5" height="12" rx="2.25" fill="#E37400" />
          <circle cx="9.25" cy="22.75" r="2.25" fill="#E37400" />
        </svg>
      );

    case 'clarity':
      return (
        <svg viewBox="0 0 32 32" className={className} fill="none" aria-label="Microsoft Clarity logo">
          <rect width="32" height="32" rx="7" fill="#0B5CAD" />
          <path
            d="M19.5 10.5C18.3 9.7 16.9 9.2 15.3 9.2C11.4 9.2 8.5 12.2 8.5 16C8.5 19.8 11.4 22.8 15.3 22.8C16.9 22.8 18.4 22.3 19.6 21.4"
            stroke="#FFFFFF"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
          <circle cx="22.2" cy="12" r="2.2" fill="#50E6FF" />
          <circle cx="22.2" cy="20" r="2.2" fill="#7FBA00" />
        </svg>
      );

    default:
      return null;
  }
};
