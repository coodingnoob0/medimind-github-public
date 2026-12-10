import { Link } from 'react-router-dom';
import { ChevronRight, CircleAlert } from 'lucide-react';
import { useApi } from '../hooks/useApi.js';

const initialsOf = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

// On your own dashboard, when you also care for people: one card each, so
// both sides of the account are visible as soon as the page loads.
export default function CareForStrip() {
  const { data } = useApi('/caretaking/patients');
  const people = data?.patients || [];
  if (!people.length) return null;
  const ordered = [...people].sort((a, b) => Number(b.needsAttention) - Number(a.needsAttention));

  return (
    <section aria-label="People you care for">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-base">People you care for</h2>
        <Link to="/caretaking" className="text-sm text-brand hover:underline">
          See all
        </Link>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {ordered.map((p) => (
          <li key={p.patientId}>
            <Link
              to={`/caretaking/patients/${p.patientId}/dashboard`}
              className={`card flex items-center gap-3 p-3 transition-colors hover:border-line-strong ${p.needsAttention ? 'border-missed/40' : ''}`}
            >
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-soft text-sm font-medium text-brand">{initialsOf(p.name)}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{p.name}</span>
                {p.needsAttention ? (
                  <span className="flex items-center gap-1 text-sm text-missed">
                    <CircleAlert className="size-3.5" aria-hidden /> Missed dose needs attention
                  </span>
                ) : (
                  <span className="block text-sm text-muted">
                    {p.adherence7d == null ? 'No doses yet' : `${p.adherence7d}% this week`}
                    {p.missed7d > 0 && ` · ${p.missed7d} missed`}
                  </span>
                )}
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
