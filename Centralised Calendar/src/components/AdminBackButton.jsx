import { useEffect } from 'react';
import { goAdminBack, recordAdminPage } from '../utils/adminNavigation.mjs';
import './admin-back.css';

export default function AdminBackButton({ onBack, disabled = false, label = 'Go back' }) {
  useEffect(() => {
    if (window.self === window.top) recordAdminPage();
  }, []);
  return (
    <button
      type="button"
      className="mwa-admin-back"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => {
        if (onBack) onBack();
        else if (window.self !== window.top)
          window.parent.postMessage({ type: 'mwa-admin-back' }, location.origin);
        else goAdminBack();
      }}
    >
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="m12 19-7-7 7-7" />
        <path d="M19 12H5" />
      </svg>
    </button>
  );
}
