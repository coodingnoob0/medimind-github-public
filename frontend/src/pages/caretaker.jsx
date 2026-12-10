import { useState } from 'react';
import { Link } from 'react-router-dom';
import { UserPlus } from 'lucide-react';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useApi, useAction } from '../hooks/useApi.js';
import { EmptyState, ErrorNote, Loading, PageHeader, Section } from '../components/ui.jsx';
import { formatDate } from '../utils/format.js';

export function IncomingInvites({ incoming, onDone }) {
  const action = useAction();
  if (!incoming?.length) return null;
  const respond = (id, approve) =>
    action.run(async () => {
      await api.post(`/caretaking/requests/${id}/respond`, { approve });
      await onDone();
    });
  return (
    <Section title="Pending invitations" className="border-info/40">
      <ErrorNote>{action.error}</ErrorNote>
      <ul className="divide-y divide-line">
        {incoming.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <p>
              <span className="font-medium">{r.patientName}</span> <span className="font-mono text-sm text-muted">{r.profileId}</span> invited you to be
              their caretaker
            </p>
            <div className="flex gap-2">
              <button className="btn-primary py-1.5" disabled={action.busy} onClick={() => respond(r.id, true)}>
                Accept
              </button>
              <button className="btn-secondary py-1.5" disabled={action.busy} onClick={() => respond(r.id, false)}>
                Decline
              </button>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function CaretakerHome() {
  const { refreshMe } = useAuth();
  const patients = useApi('/caretaking/patients');
  const requests = useApi('/caretaking/requests');
  const reloadAll = async () => {
    await Promise.all([patients.reload(), requests.reload(), refreshMe()]);
  };

  if (patients.loading && !patients.data) return <Loading />;
  const list = patients.data?.patients || [];
  const addButton = (
    <Link to="/caretaking/add" className={list.length ? 'btn-secondary' : 'btn-primary'}>
      <UserPlus className="size-4" aria-hidden /> Add someone
    </Link>
  );

  return (
    <div className="stagger space-y-6">
      <PageHeader title="People you care for" action={list.length ? addButton : null} />
      <ErrorNote>{patients.error}</ErrorNote>
      <IncomingInvites incoming={requests.data?.incoming} onDone={reloadAll} />
      {requests.data?.waiting?.length > 0 && (
        <Section title="Waiting for confirmation">
          <ul className="divide-y divide-line">
            {requests.data.waiting.map((r) => (
              <li key={r.id} className="py-3 text-ink-soft">
                You accepted <span className="font-medium text-ink">{r.patientName}</span>'s invite. They'll confirm it's you, then you'll see their
                information here.
              </li>
            ))}
          </ul>
        </Section>
      )}
      {list.length === 0 ? (
        <EmptyState title="You're not linked to anyone yet" action={addButton}>
          There are two ways to get linked: wait for a patient to invite you, or send a request to a patient yourself. Either way, nothing is
          shared until the patient agrees.
        </EmptyState>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((p) => (
            <li key={p.patientId}>
              <Link to={`/caretaking/patients/${p.patientId}/dashboard`} className="card block p-5 transition hover:-translate-y-0.5 hover:shadow-lg">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-lg font-semibold">{p.name}</p>
                    <p className="text-sm text-muted">
                      {[p.relationshipLabel, p.isPrimary ? 'Primary' : 'Backup', p.accessLevel === 'edit' ? 'Edit access' : 'Read-only'].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  {p.needsAttention && (
                    <span className="rounded-full bg-missed-soft px-2.5 py-0.5 text-sm font-medium text-missed">
                      <span aria-hidden>! </span>Needs attention
                    </span>
                  )}
                </div>
                <div className="mt-5 flex items-center gap-3">
                  <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-line" aria-hidden>
                    <div className="h-full bg-taken" style={{ width: `${p.adherence7d ?? 0}%` }} />
                  </div>
                  <span className="text-sm font-medium">{p.adherence7d == null ? 'No doses yet' : `${p.adherence7d}% this week`}</span>
                </div>
                {p.missed7d > 0 && <p className="mt-2 text-sm text-missed">{p.missed7d} missed in the last 7 days</p>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function CaretakerAddPatient() {
  const { user } = useAuth();
  const requests = useApi('/caretaking/requests');
  const [contact, setContact] = useState('');
  const [message, setMessage] = useState(null);
  const action = useAction();

  const submit = (e) => {
    e.preventDefault();
    setMessage(null);
    action.run(async () => {
      const { data } = await api.post('/caretaking/requests', { contact });
      setMessage(data.message);
      setContact('');
      await requests.reload();
    });
  };

  return (
    <div className="stagger mx-auto max-w-2xl space-y-6">
      <PageHeader eyebrow="People you care for" title="Add someone you care for">
        Enter the email or phone number they use for MediMind. They'll see your request and decide whether to approve it and what access you get.
      </PageHeader>
      <Section>
        <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row">
          <input className="flex-1" aria-label="Patient email, phone or Profile ID" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Email, mobile number or Profile ID" />
          <button className="btn-primary" disabled={!contact.trim() || action.busy}>
            Send request
          </button>
        </form>
        <ErrorNote>{action.error}</ErrorNote>
        {message && <p className="mt-3 rounded-lg bg-taken-soft px-3 py-2 text-taken">{message}</p>}
      </Section>
      <Section title="Your requests">
        {!requests.data?.outgoing.length ? (
          <p className="text-muted">No requests sent yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {requests.data.outgoing.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-3">
                <span>
                  {r.contact} <span className="text-sm text-muted">· sent {formatDate(r.createdAt, user.timezone)}</span>
                </span>
                <span className={`rounded-full px-2.5 py-0.5 text-sm font-medium ${r.status === 'pending' ? 'bg-info-soft text-info' : 'bg-line text-ink-soft'}`}>
                  {r.status === 'pending' ? 'Waiting for approval' : 'Declined'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
