import { useEffect, useRef } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';

export function PageHeader({ eyebrow, title, action, children }) {
  return (
    <header className="mb-6 flex flex-col gap-4 sm:mb-8 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow && <p className="mb-1 text-sm text-muted">{eyebrow}</p>}
        <h1 className="text-2xl sm:text-3xl">{title}</h1>
        {children && <p className="mt-2 max-w-2xl text-ink-soft">{children}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </header>
  );
}

export function Section({ title, description, action, children, className = '' }) {
  return (
    <section className={`card p-4 sm:p-6 ${className}`}>
      {(title || action) && (
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            {title && <h2 className="text-lg">{title}</h2>}
            {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function ErrorNote({ children }) {
  if (!children) return null;
  return (
    <p role="alert" className="flex items-start gap-2 rounded-lg border border-missed/20 bg-missed-soft px-3 py-2.5 text-sm text-missed">
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

export function Hint({ children }) {
  return <p className="text-sm text-muted">{children}</p>;
}

export function Loading({ label = 'Loading' }) {
  return (
    <div className="flex items-center gap-2.5 py-10 text-muted" role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden />
      {label}…
    </div>
  );
}

export function EmptyState({ icon: Icon, title, children, action }) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-line-strong bg-card/60 px-6 py-12 text-center">
      {Icon && (
        <span className="mb-4 grid size-12 place-items-center rounded-full bg-brand-soft text-brand">
          <Icon className="size-6" aria-hidden />
        </span>
      )}
      <h3 className="text-lg">{title}</h3>
      {children && <p className="mt-1.5 max-w-md text-ink-soft">{children}</p>}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}

// Modal confirmation. Rendered only while open.
// confirmDisabled: keep only the confirm button disabled (e.g. until a
// typed confirmation matches); Cancel always works unless busy.
export function ConfirmDialog({ open, title, children, confirmLabel = 'Confirm', danger, busy, confirmDisabled, onConfirm, onCancel }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (open && el && !el.open) el.showModal();
    if (!open && el?.open) el.close();
  }, [open]);
  if (!open) return null;
  return (
    <dialog
      ref={ref}
      onCancel={onCancel}
      className="m-auto w-[min(calc(100vw-2rem),28rem)] rounded-2xl border border-line bg-card p-0 text-ink shadow-(--shadow-pop) backdrop:bg-ink/40"
    >
      <div className="p-5 sm:p-6">
        <h2 className="text-xl">{title}</h2>
        <div className="mt-2 space-y-3 text-ink-soft">{children}</div>
        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button className="btn-secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button className={danger ? 'btn bg-missed text-white hover:bg-missed/90' : 'btn-primary'} onClick={onConfirm} disabled={busy || confirmDisabled}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function Field({ label, htmlFor, hint, error, optional, children }) {
  return (
    <div className="flex flex-col gap-1.5">
      {label && (
        <label htmlFor={htmlFor}>
          {label}
          {optional && <span className="font-normal text-muted"> (optional)</span>}
        </label>
      )}
      {children}
      {hint && <Hint>{hint}</Hint>}
      {error && <p className="text-sm text-missed">{error}</p>}
    </div>
  );
}

// "Disabled, not hidden": a control that can't be used right now, with the
// reason shown inline.
export function DisabledReason({ children }) {
  if (!children) return null;
  return <p className="mt-1.5 text-sm text-muted">{children}</p>;
}

export function Toggle({ checked, onChange, label, disabled, description }) {
  return (
    <label className={`flex items-start justify-between gap-4 py-1 font-normal ${disabled ? 'opacity-55' : 'cursor-pointer'}`}>
      <span className="text-base text-ink">
        {label}
        {description && <span className="mt-0.5 block text-sm text-muted">{description}</span>}
      </span>
      <input type="checkbox" className="peer sr-only" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span
        aria-hidden
        className="relative mt-0.5 h-6 w-11 shrink-0 rounded-full bg-line-strong transition-colors peer-checked:bg-brand peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand after:absolute after:top-0.5 after:left-0.5 after:size-5 after:rounded-full after:bg-white after:shadow-sm after:transition-transform peer-checked:after:translate-x-5"
      />
    </label>
  );
}

// Segmented control: a small set of mutually exclusive options.
export function Segmented({ options, value, onChange, label, disabled, size = 'md' }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg bg-paper p-1 ring-1 ring-line ring-inset">
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          disabled={disabled}
          onClick={() => value !== v && onChange(v)}
          className={`rounded-md font-medium transition-colors disabled:cursor-not-allowed ${size === 'sm' ? 'px-3 py-1 text-sm' : 'px-4 py-1.5'} ${
            value === v ? 'bg-card text-ink shadow-sm ring-1 ring-line' : 'text-muted hover:text-ink'
          }`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function StatCard({ label, value, detail, icon: Icon, tone = 'brand', children }) {
  const tones = {
    brand: 'bg-brand-soft text-brand',
    taken: 'bg-taken-soft text-taken',
    missed: 'bg-missed-soft text-missed',
    info: 'bg-info-soft text-info',
  };
  return (
    <div className="card min-w-0 p-3 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-xs text-muted sm:text-sm">{label}</p>
        {Icon && (
          <span className={`hidden size-8 shrink-0 place-items-center rounded-lg sm:grid ${tones[tone]}`}>
            <Icon className="size-4" aria-hidden />
          </span>
        )}
      </div>
      <p className="mt-1 truncate text-lg font-semibold tracking-tight sm:mt-2 sm:text-2xl">{value}</p>
      {detail && <p className="mt-0.5 truncate text-xs text-muted sm:text-sm">{detail}</p>}
      {children}
    </div>
  );
}
