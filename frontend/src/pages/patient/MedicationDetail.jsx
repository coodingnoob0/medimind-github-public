import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api/client.js';
import { usePatientScope } from '../../context/PatientScope.jsx';
import { useApi, useAction } from '../../hooks/useApi.js';
import { DoseBadge } from '../../components/badges.jsx';
import { ConfirmDialog, DisabledReason, ErrorNote, Loading, PageHeader, Section } from '../../components/ui.jsx';
import { formatDate, formatDateTime, formatTimeShort, scheduleSummary } from '../../utils/format.js';

const DOT = {
  confirmed: 'bg-taken',
  missed: 'bg-missed',
  skipped: 'bg-muted',
  delivery_failed: 'bg-caution',
  scheduled: 'bg-line',
  reminded: 'bg-info',
  snoozed: 'bg-info',
};

export default function MedicationDetail() {
  const { medicationId } = useParams();
  const { patientId, base, viewerZone, caps, relation } = usePatientScope();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi(`/patients/${patientId}/medications/${medicationId}`);
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState('');
  const [severity, setSeverity] = useState('mild');
  const action = useAction();

  if (loading && !data) return <Loading />;
  if (error) return <ErrorNote>{error}</ErrorNote>;
  const { medication: m, editRules: rules, history, notes, drug, nextDose } = data;
  const canNote = relation === 'self' || relation === 'provider' || caps.editSchedule;

  const discontinue = () =>
    action.run(async () => {
      await api.post(`/patients/${patientId}/medications/${medicationId}/discontinue`);
      navigate(`${base}/medications`);
    });

  const addNote = (e) => {
    e.preventDefault();
    action.run(async () => {
      await api.post(`/patients/${patientId}/medications/${medicationId}/notes`, { note, severity });
      setNote('');
      await reload();
    });
  };

  const past = history.filter((h) => new Date(h.scheduledTime) <= new Date()).reverse();
  return (
    <div className="stagger space-y-6">
      <PageHeader eyebrow="Medication" title={m.name} />

      <Section>
        <dl className="grid gap-5 sm:grid-cols-2">
          {[
            ['Dosage', m.strength || '—'],
            ['Schedule', scheduleSummary(m)],
            ...(m.status === 'active' && m.scheduleType === 'scheduled'
              ? [['Next reminder', nextDose ? (nextDose.state === 'scheduled' ? formatDateTime(nextDose.scheduledTime, viewerZone) : 'Due now') : 'None scheduled']]
              : []),
            ['Urgency', m.urgency === 'critical' ? 'Critical' : 'Standard'],
            ['Status', m.status === 'active' ? 'Active' : 'Discontinued'],
            ['Added by', `${m.ownerName || '—'}${m.source === 'provider' ? ' (care provider)' : ''}`],
            ...(m.supply?.quantityOnHand != null ? [['On hand', `${m.supply.quantityOnHand}${m.refillThreshold != null ? ` (refill reminder at ${m.refillThreshold})` : ''}`]] : []),
          ].map(([k, v]) => (
            <div key={k}>
              <dt className="text-sm text-muted">{k}</dt>
              <dd className="mt-1 text-lg">{v}</dd>
            </div>
          ))}
        </dl>
        {m.notes && <p className="mt-5 rounded-lg bg-paper p-3 text-ink-soft">{m.notes}</p>}
        {drug && (
          <p className="mt-4 text-sm text-ink-soft">
            {drug.ingredientNames?.join(', ')} · DIN {m.din || drug.din} ·{' '}
            <a href={drug.productInfoUrl} target="_blank" rel="noreferrer" className="underline underline-offset-4">
              Product information (Health Canada)
            </a>
          </p>
        )}
      </Section>

      <Section title="Last two weeks">
        {past.length === 0 ? (
          <p className="text-muted">No doses recorded yet.</p>
        ) : (
          <>
            <div className="mb-4 flex flex-wrap gap-1.5" aria-hidden>
              {past.map((h) => (
                <span key={h.id} title={`${formatDateTime(h.scheduledTime, viewerZone)}: ${h.state}`} className={`size-4 rounded-full ${DOT[h.state] || 'bg-line'}`} />
              ))}
            </div>
            <ul className="divide-y divide-line">
              {[...past].reverse().slice(0, 10).map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-3 py-2.5">
                  <span>
                    {formatDate(h.scheduledTime, viewerZone)} · {formatTimeShort(h.scheduledTime, viewerZone)}
                  </span>
                  <DoseBadge state={h.state} late={h.late} />
                </li>
              ))}
            </ul>
          </>
        )}
      </Section>

      <Section title="Side effect notes">
        {notes.length === 0 && <p className="text-muted">No notes yet.</p>}
        <ul className="space-y-3">
          {notes.map((n) => (
            <li key={n.id} className="rounded-xl border border-line p-3">
              <p>{n.note}</p>
              <p className="mt-1 text-sm text-muted">
                <span className="font-medium capitalize">{n.severity}</span> · {n.author} · {formatDateTime(n.createdAt, viewerZone)}
              </p>
            </li>
          ))}
        </ul>
        {canNote ? (
          <form onSubmit={addNote} className="mt-4 space-y-2">
            <textarea
              aria-label="New side effect note"
              rows={2}
              maxLength={2000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. mild nausea after morning dose"
            />
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
              <select aria-label="Severity" className="sm:w-44" value={severity} onChange={(e) => setSeverity(e.target.value)}>
                <option value="mild">Mild</option>
                <option value="moderate">Moderate</option>
                <option value="severe">Severe</option>
              </select>
              <button className="btn-secondary shrink-0" disabled={!note.trim() || action.busy}>
                Add note
              </button>
            </div>
          </form>
        ) : (
          <DisabledReason>Read-only access: you can view notes but not add them.</DisabledReason>
        )}
      </Section>

      <ErrorNote>{action.error}</ErrorNote>
      {m.status === 'active' && (
        <div className="flex flex-wrap items-start justify-end gap-3">
          <div className="text-right">
            <Link
              to={`${base}/medications/${medicationId}/edit`}
              className={`btn-secondary ${rules.groups.length ? '' : 'pointer-events-none opacity-45'}`}
              aria-disabled={!rules.groups.length}
            >
              Edit
            </Link>
          </div>
          <div className="text-right">
            <button className="btn-danger" disabled={!rules.canDiscontinue} onClick={() => setConfirming(true)}>
              Discontinue
            </button>
          </div>
        </div>
      )}
      {rules.lockedReason && <DisabledReason>{rules.lockedReason}</DisabledReason>}

      <ConfirmDialog
        open={confirming}
        title={`Discontinue ${m.name}?`}
        confirmLabel="Discontinue"
        danger
        busy={action.busy}
        onCancel={() => setConfirming(false)}
        onConfirm={discontinue}
      >
        <p>All upcoming reminders for this medication will be cancelled. Its history stays in your reports.</p>
      </ConfirmDialog>
    </div>
  );
}
