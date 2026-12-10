import { Eye } from 'lucide-react';

// On every page showing a patient's data from someone else's account, so
// whose data this is can't be missed.
export default function ViewingBanner({ patientName, relation }) {
  return (
    <div className="mb-6 flex items-center gap-3 rounded-xl border border-caution/25 bg-caution-soft px-4 py-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-card text-caution">
        <Eye className="size-4.5" aria-hidden />
      </span>
      <p className="min-w-0 text-ink-soft">
        <span className="text-sm">Viewing</span>{' '}
        <span className="font-semibold text-ink">{patientName}</span>{' '}
        <span className="text-sm">as their {relation === 'provider' ? 'care provider' : 'caretaker'}</span>
      </p>
    </div>
  );
}
