import { useState } from 'react';
import { Link } from 'react-router-dom';
import { usePatientScope } from '../../context/PatientScope.jsx';
import { useApi } from '../../hooks/useApi.js';
import { MedBadge } from '../../components/badges.jsx';
import { ChevronRight, Pill, Plus } from 'lucide-react';
import { DisabledReason, EmptyState, ErrorNote, Loading, PageHeader, Segmented } from '../../components/ui.jsx';
import { scheduleSummary } from '../../utils/format.js';

export default function MedicationList() {
  const { patientId, caps, base, relation } = usePatientScope();
  const [showDiscontinued, setShowDiscontinued] = useState(false);
  const { data, error, loading } = useApi(`/patients/${patientId}/medications`, showDiscontinued ? { status: 'discontinued' } : undefined);

  const addButton = (
    <div className="sm:text-right">
      {caps.editMedications ? (
        <Link to={`${base}/medications/new`} className="btn-primary">
          <Plus className="size-4" aria-hidden /> Add medication
        </Link>
      ) : (
        <>
          <button className="btn-primary" disabled>
            <Plus className="size-4" aria-hidden /> Add medication
          </button>
          <DisabledReason>
            {relation === 'caretaker' ? 'You have read-only access. The patient can give you edit access.' : 'Read-only access.'}
          </DisabledReason>
        </>
      )}
    </div>
  );

  return (
    <div className="stagger">
      <PageHeader title="Medications" action={addButton} />
      <div className="mb-4">
        <Segmented label="Show" value={showDiscontinued ? 'old' : 'current'} onChange={(v) => setShowDiscontinued(v === 'old')} options={[['current', 'Current'], ['old', 'Discontinued']]} />
      </div>
      {loading && !data && <Loading />}
      <ErrorNote>{error}</ErrorNote>
      {data && data.medications.length === 0 && (
        <EmptyState icon={Pill} title={showDiscontinued ? 'No discontinued medications' : 'No medications yet'}>
          {!showDiscontinued && 'Add a medication to start getting reminders.'}
        </EmptyState>
      )}
      <ul className="space-y-2">
        {data?.medications.map((m) => (
          <li key={m.id}>
            <Link to={`${base}/medications/${m.id}`} className="card flex items-center gap-4 p-4 transition-colors hover:border-line-strong sm:p-5">
              <span className="hidden size-10 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand sm:grid">
                <Pill className="size-5" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-2 font-medium">
                  {m.name}
                  {m.urgency === 'critical' && <span className="text-xs font-medium text-missed">Critical</span>}
                </p>
                <p className="mt-0.5 text-sm text-ink-soft">{[m.strength, scheduleSummary(m)].filter(Boolean).join(' · ')}</p>
                {m.source === 'provider' && <p className="mt-0.5 text-sm text-muted">Prescribed by a care provider</p>}
                <div className="mt-2 sm:hidden">
                  {m.status === 'active' ? <MedBadge badge={m.badge} /> : <span className="text-sm text-muted">Discontinued</span>}
                </div>
              </div>
              <div className="hidden sm:block">
                {m.status === 'active' ? <MedBadge badge={m.badge} /> : <span className="text-sm text-muted">Discontinued</span>}
              </div>
              <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
