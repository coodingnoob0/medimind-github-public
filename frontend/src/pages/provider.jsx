import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, Plus, Search, ShieldAlert, Users } from 'lucide-react';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useApi, useAction } from '../hooks/useApi.js';
import { PatientStatusBadge } from '../components/badges.jsx';
import { EmptyState, ErrorNote, Field, Hint, Loading, PageHeader, Section } from '../components/ui.jsx';
import { formatDate, formatDateTime } from '../utils/format.js';

const SORTS = {
  status: (a, b) => ({ unacknowledged_issue: 0, recent_missed: 1, on_track: 2 })[a.status] - ({ unacknowledged_issue: 0, recent_missed: 1, on_track: 2 })[b.status],
  name: (a, b) => a.name.localeCompare(b.name),
  adherence: (a, b) => (a.adherence30d ?? 101) - (b.adherence30d ?? 101),
};

export function ProviderDashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('status');
  const patients = useApi('/provider/patients');
  const alerts = useApi('/provider/alerts');
  const action = useAction();

  const rows = useMemo(() => {
    const list = (patients.data?.patients || []).filter((p) => p.name.toLowerCase().includes(q.toLowerCase()));
    return [...list].sort(SORTS[sort]);
  }, [patients.data, q, sort]);

  const ack = (id) =>
    action.run(async () => {
      await api.post(`/provider/alerts/${id}/acknowledge`);
      await Promise.all([alerts.reload(), patients.reload()]);
    });

  return (
    <div className="stagger space-y-6">
      <PageHeader eyebrow={user.providerProfile?.practice} title="My Patients" />
      {alerts.data?.alerts.length > 0 && (
        <Section title="Open alerts" className="border-missed/30">
          <ErrorNote>{action.error}</ErrorNote>
          <ul className="divide-y divide-line">
            {alerts.data.alerts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <Link to={`/provider/patients/${a.patient.id}/dashboard`} className="font-medium hover:underline">
                    {a.patient.name}
                  </Link>
                  <p className="text-ink-soft">{a.summary}</p>
                  <p className="text-sm text-muted">{formatDateTime(a.triggeredAt, user.timezone)}</p>
                </div>
                <button className="btn-secondary py-1.5" disabled={action.busy} onClick={() => ack(a.id)}>
                  Acknowledge
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input className="pl-9!" type="search" aria-label="Search patients" placeholder="Search by name, email or Profile ID" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select aria-label="Sort by" className="sm:w-56" value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="status">Needs attention first</option>
          <option value="adherence">Lowest adherence first</option>
          <option value="name">Name</option>
        </select>
        <Link to="/provider/add" className="btn-primary">
          <Plus className="size-4" aria-hidden /> Add a patient
        </Link>
      </div>
      {patients.loading && !patients.data && <Loading />}
      <ErrorNote>{patients.error}</ErrorNote>
      {patients.data && rows.length === 0 ? (
        <EmptyState icon={Users} title={q ? 'No matches' : 'No linked patients yet'}>
          {!q && 'Send a patient a link request. They approve it from their own account.'}
        </EmptyState>
      ) : (
        <div className="card overflow-hidden">
          {/* Phones: one card per patient */}
          <ul className="divide-y divide-line md:hidden">
            {rows.map((p) => (
              <li key={p.patientId}>
                <Link to={`/provider/patients/${p.patientId}/dashboard`} className="flex items-center gap-3 p-4 hover:bg-paper">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{p.name}</p>
                    <p className="mt-0.5 text-sm text-muted">
                      {p.adherence30d == null ? 'No doses yet' : `${p.adherence30d}% adherence`}
                      {p.lastMissedAt && ` · missed ${formatDate(p.lastMissedAt, user.timezone)}`}
                    </p>
                  </div>
                  <PatientStatusBadge status={p.status} />
                  <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
          <table className="hidden w-full text-left md:table">
            <thead className="border-b border-line bg-paper/60">
              <tr className="text-sm text-muted">
                <th className="px-5 py-3 font-medium">Patient</th>
                <th className="px-5 py-3 font-medium">Status</th>
                <th className="px-5 py-3 font-medium">30-day adherence</th>
                <th className="px-5 py-3 font-medium">Last missed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((p) => (
                <tr key={p.patientId} className="cursor-pointer hover:bg-paper" onClick={() => navigate(`/provider/patients/${p.patientId}/dashboard`)}>
                  <td className="px-5 py-3.5">
                    <Link to={`/provider/patients/${p.patientId}/dashboard`} className="font-medium hover:text-brand" onClick={(e) => e.stopPropagation()}>
                      {p.name}
                    </Link>
                    <p className="text-sm text-muted">
                      <span className="font-mono">{p.profileId}</span> · {p.email}
                    </p>
                  </td>
                  <td className="px-5 py-3.5">
                    <PatientStatusBadge status={p.status} />
                  </td>
                  <td className="px-5 py-3.5">
                    <div className="flex items-center gap-3">
                      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-paper" aria-hidden>
                        <div className="h-full rounded-full bg-taken" style={{ width: `${p.adherence30d ?? 0}%` }} />
                      </div>
                      <span className="tabular-nums">{p.adherence30d == null ? '—' : `${p.adherence30d}%`}</span>
                    </div>
                  </td>
                  <td className="px-5 py-3.5 text-ink-soft">{p.lastMissedAt ? formatDate(p.lastMissedAt, user.timezone) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ProviderAddPatient() {
  const { user } = useAuth();
  const invites = useApi('/provider/invites');
  const [contact, setContact] = useState('');
  const [sent, setSent] = useState(false);
  const action = useAction();
  const respond = (id, approve) =>
    action.run(async () => {
      await api.post(`/provider/invites/${id}/respond`, { approve });
      await invites.reload();
    });
  return (
    <div className="stagger mx-auto max-w-2xl space-y-6">
      <PageHeader eyebrow="Care provider" title="Add a patient">
        The patient gets an invite and must approve it before you can see anything.
      </PageHeader>
      <Section>
        <form
          className="flex flex-col gap-3 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            setSent(false);
            action.run(async () => {
              await api.post('/provider/invites', { contact });
              setContact('');
              setSent(true);
              await invites.reload();
            });
          }}
        >
          <input className="flex-1" aria-label="Patient email, phone or Profile ID" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Email, mobile number or Profile ID" />
          <button className="btn-primary" disabled={!contact.trim() || action.busy}>
            Send request
          </button>
        </form>
        <ErrorNote>{action.error}</ErrorNote>
        {sent && <p className="mt-3 rounded-lg bg-taken-soft px-3 py-2 text-taken">Request sent.</p>}
      </Section>
      <Section title="Pending requests">
        {!invites.data?.invites.length ? (
          <p className="text-muted">No outstanding requests.</p>
        ) : (
          <ul className="divide-y divide-line">
            {invites.data.invites.map((r) =>
              r.confirm ? (
                <li key={r.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="font-medium">
                      {r.confirm.name} <span className="font-mono text-sm font-normal text-muted">{r.confirm.profileId}</span>
                    </p>
                    <p className="text-sm text-muted">
                      Accepted the invite you sent to {r.contact}, from {r.confirm.email}. Is this your patient?
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:flex">
                    <button className="btn-secondary" disabled={action.busy} onClick={() => respond(r.id, false)}>
                      Not my patient
                    </button>
                    <button className="btn-primary" disabled={action.busy} onClick={() => respond(r.id, true)}>
                      Yes, confirm
                    </button>
                  </div>
                </li>
              ) : (
                <li key={r.id} className="flex items-center justify-between gap-3 py-3">
                  <span>
                    {r.contact} <span className="text-sm text-muted">· {formatDate(r.createdAt, user.timezone)}</span>
                  </span>
                  <span className={`chip ${r.status === 'pending' ? 'bg-info-soft text-info' : 'bg-paper text-ink-soft'}`}>
                    {r.status === 'pending' ? 'Waiting for patient' : 'Declined'}
                  </span>
                </li>
              ),
            )}
          </ul>
        )}
      </Section>
    </div>
  );
}

const CONDITIONS = {
  missed_continuous_hours: { label: 'Missed doses with nothing confirmed for…', describe: (c) => `No confirmed dose for ${c.hours}+ hours after a miss` },
  missed_count_in_days: { label: 'Number of missed doses in a period', describe: (c) => `${c.count}+ missed doses in ${c.days} day${c.days > 1 ? 's' : ''}` },
};
const CHANNEL_LABEL = { in_app: 'In-app', sms: 'Text', voice: 'Call' };
const blankRule = { patientId: '', condition: { type: 'missed_continuous_hours', hours: 24, count: 3, days: 7 }, channels: ['in_app'], active: true };

function RuleForm({ initial, patients, onSave, onCancel, busy }) {
  const [rule, setRule] = useState(initial);
  const c = rule.condition;
  const setCond = (patch) => setRule({ ...rule, condition: { ...c, ...patch } });
  const toggleChannel = (ch) =>
    setRule({ ...rule, channels: rule.channels.includes(ch) ? rule.channels.filter((x) => x !== ch) : [...rule.channels, ch] });
  const submit = (e) => {
    e.preventDefault();
    const condition = c.type === 'missed_continuous_hours' ? { type: c.type, hours: Number(c.hours) } : { type: c.type, count: Number(c.count), days: Number(c.days) };
    onSave({ patientId: rule.patientId || null, condition, channels: rule.channels, active: rule.active });
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Applies to" htmlFor="rp">
        <select id="rp" value={rule.patientId} onChange={(e) => setRule({ ...rule, patientId: e.target.value })}>
          <option value="">All my patients (default)</option>
          {patients.map((p) => (
            <option key={p.patientId} value={p.patientId}>
              {p.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Condition" htmlFor="rc">
        <select id="rc" value={c.type} onChange={(e) => setCond({ type: e.target.value })}>
          {Object.entries(CONDITIONS).map(([k, v]) => (
            <option key={k} value={k}>
              {v.label}
            </option>
          ))}
        </select>
      </Field>
      {c.type === 'missed_continuous_hours' ? (
        <Field label="Hours" htmlFor="rh">
          <input id="rh" type="number" min="1" max="336" value={c.hours} onChange={(e) => setCond({ hours: e.target.value })} className="w-32" />
        </Field>
      ) : (
        <div className="flex gap-3">
          <Field label="Missed doses" htmlFor="rn">
            <input id="rn" type="number" min="1" value={c.count} onChange={(e) => setCond({ count: e.target.value })} className="w-28" />
          </Field>
          <Field label="Within days" htmlFor="rd">
            <input id="rd" type="number" min="1" max="60" value={c.days} onChange={(e) => setCond({ days: e.target.value })} className="w-28" />
          </Field>
        </div>
      )}
      <fieldset>
        <legend className="text-sm font-medium text-ink-soft">Notify me by</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {Object.entries(CHANNEL_LABEL).map(([ch, l]) => (
            <button type="button" key={ch} aria-pressed={rule.channels.includes(ch)} onClick={() => toggleChannel(ch)} className={`min-h-10 rounded-lg border px-4 text-sm font-medium transition-colors ${rule.channels.includes(ch) ? 'border-brand bg-brand-soft text-brand' : 'border-line-strong bg-card text-ink-soft hover:bg-paper'}`}>
              {l}
            </button>
          ))}
        </div>
      </fieldset>
      <Hint>This is your own alert, not a replacement for the patient's caretaker notifications.</Hint>
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn-primary" disabled={busy || !rule.channels.length}>
          Save rule
        </button>
      </div>
    </form>
  );
}

export function AlertRules() {
  const rules = useApi('/provider/rules');
  const patients = useApi('/provider/patients');
  const [editing, setEditing] = useState(null); // 'new' | rule
  const action = useAction();

  const save = (body) =>
    action.run(async () => {
      if (editing === 'new') await api.post('/provider/rules', body);
      else await api.put(`/provider/rules/${editing.id}`, body);
      setEditing(null);
      await rules.reload();
    });
  const remove = (id) =>
    action.run(async () => {
      await api.delete(`/provider/rules/${id}`);
      await rules.reload();
    });

  return (
    <div className="stagger mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="Alert Rules"
        action={
          <button className="btn-primary" onClick={() => setEditing('new')} disabled={Boolean(editing)}>
            <Plus className="size-4" aria-hidden /> Add rule
          </button>
        }
      >
        Your dashboard always shows who needs attention. Rules add a push alert for the conditions you care about. A patient-specific rule
        replaces your default rule of the same kind for that patient.
      </PageHeader>
      <ErrorNote>{action.error || rules.error}</ErrorNote>
      {editing && (
        <Section title={editing === 'new' ? 'New rule' : 'Edit rule'}>
          <RuleForm
            initial={
              editing === 'new'
                ? blankRule
                : { ...blankRule, ...editing, patientId: editing.patient?.id || '', condition: { ...blankRule.condition, ...editing.condition } }
            }
            patients={patients.data?.patients || []}
            busy={action.busy}
            onCancel={() => setEditing(null)}
            onSave={save}
          />
        </Section>
      )}
      {rules.loading && !rules.data && <Loading />}
      {rules.data?.rules.length === 0 && !editing && <EmptyState icon={ShieldAlert} title="No rules yet">Example: text me if a patient has missed doses for 24 hours straight.</EmptyState>}
      <ul className="space-y-3">
        {rules.data?.rules.map((r) => (
          <li key={r.id} className="card flex flex-wrap items-center justify-between gap-3 p-5">
            <div>
              <p className="text-sm text-muted">{r.patient ? r.patient.name : 'Default · all patients'}</p>
              <p className="mt-1 font-medium">{CONDITIONS[r.condition.type].describe(r.condition)}</p>
              <p className="text-sm text-ink-soft">
                {r.channels.map((c) => CHANNEL_LABEL[c]).join(' + ')}
                {!r.active && ' · paused'}
              </p>
            </div>
            <div className="flex gap-2">
              <button className="btn-quiet" onClick={() => setEditing(r)}>
                Edit
              </button>
              <button className="btn-quiet text-missed" onClick={() => remove(r.id)}>
                Delete
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
