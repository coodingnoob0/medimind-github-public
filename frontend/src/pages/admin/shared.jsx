import { useEffect, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';

export const JOB_LABELS = {
  'generate-occurrences': 'Plan upcoming doses',
  'process-doses': 'Dose reminders and escalation',
  'send-messages': 'Send texts and calls',
  'upcoming-doses': 'Due-soon notices',
  'pipeline-watchdog': 'Pipeline watchdog',
  'provider-rules': 'Care provider alert rules',
  'dpd-sync': 'Health Canada drug data sync',
};

const ROLE_STYLE = {
  patient: 'bg-brand-soft text-brand',
  caretaker: 'bg-info-soft text-info',
  provider: 'bg-caution-soft text-caution',
  admin: 'bg-ink text-white',
};
const ROLE_LABEL = { patient: 'Patient', caretaker: 'Caretaker', provider: 'Care provider', admin: 'Admin' };

export function RoleChips({ roles }) {
  if (!roles.length) return <span className="text-sm text-muted">No role yet</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {roles.map((r) => (
        <span key={r} className={`chip text-xs ${ROLE_STYLE[r]}`}>
          {ROLE_LABEL[r]}
        </span>
      ))}
    </span>
  );
}

const STATUS = {
  active: ['Active', 'bg-taken-soft text-taken'],
  pending_verification: ['Unverified', 'bg-caution-soft text-caution'],
  disabled: ['Disabled', 'bg-missed-soft text-missed'],
};
export function StatusChip({ status }) {
  const [label, cls] = STATUS[status] || [status, 'bg-paper text-ink-soft'];
  return <span className={`chip text-xs ${cls}`}>{label}</span>;
}

const HEALTH = {
  ok: ['OK', 'bg-taken-soft text-taken'],
  running: ['Running', 'bg-info-soft text-info'],
  waiting: ['Waiting for first run', 'bg-paper text-ink-soft ring-1 ring-line ring-inset'],
  failing: ['Failing', 'bg-missed-soft text-missed'],
  overdue: ['Overdue', 'bg-caution-soft text-caution'],
  not_scheduled: ['Not scheduled', 'bg-paper text-muted ring-1 ring-line ring-inset'],
};
export function HealthChip({ health }) {
  const [label, cls] = HEALTH[health] || [health, 'bg-paper'];
  return <span className={`chip text-xs ${cls}`}>{label}</span>;
}

// Small "…" actions menu for a table row.
export function RowMenu({ label, items }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (e.type === 'keydown' ? e.key === 'Escape' : !ref.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  const visible = items.filter(Boolean);
  if (!visible.length) return null;
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label={label} className="rounded-lg p-2 text-muted hover:bg-paper hover:text-ink">
        <MoreHorizontal className="size-4" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-30 mt-1 w-56 overflow-hidden rounded-xl border border-line bg-card p-1 shadow-(--shadow-pop)">
          {visible.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm hover:bg-paper ${it.danger ? 'text-missed' : 'text-ink'}`}
            >
              {it.icon && <it.icon className="size-4" aria-hidden />}
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
