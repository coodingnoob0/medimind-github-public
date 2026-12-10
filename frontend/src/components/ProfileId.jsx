import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

// The account's Profile ID with a copy button.
export default function ProfileId({ value, className = '' }) {
  const [copied, setCopied] = useState(false);
  if (!value) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be unavailable over plain http; the ID is still selectable.
    }
  };
  return (
    <span className={`inline-flex items-center gap-1 ${className}`}>
      <span className="font-mono text-sm tracking-wide text-ink-soft select-all">{value}</span>
      <button type="button" onClick={copy} className="rounded p-1 text-muted hover:bg-sage-soft hover:text-ink" aria-label={copied ? 'Copied' : 'Copy Profile ID'}>
        {copied ? <Check className="size-3.5 text-taken" /> : <Copy className="size-3.5" />}
      </button>
    </span>
  );
}
