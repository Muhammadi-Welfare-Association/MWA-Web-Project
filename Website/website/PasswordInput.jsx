import React, { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import './password-input.css';

// Password field with a show/hide toggle. Accepts the same props as <input>; `type` is managed here.
export default function PasswordInput({ className = '', disabled, ...props }) {
  const [visible, setVisible] = useState(false);
  return (
    <span className={'mwa-password ' + className}>
      <input {...props} disabled={disabled} type={visible ? 'text' : 'password'} />
      <button
        type="button"
        className="mwa-password-toggle"
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        title={visible ? 'Hide password' : 'Show password'}
        disabled={disabled}
        onClick={() => setVisible((value) => !value)}
      >
        {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
      </button>
    </span>
  );
}
