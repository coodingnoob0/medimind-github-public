import { useState } from 'react';
import { api } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApi, useAction } from '../../hooks/useApi.js';
import { HeartHandshake, Plus } from 'lucide-react';
import { ConfirmDialog, DisabledReason, EmptyState, ErrorNote, Loading, PageHeader, Section, Segmented, Toggle } from '../../components/ui.jsx';

function LabelInput({ link, onSave }) {
  const [value, setValue] = useState(link.relationshipLabel || '');
  return (
    <input
      aria-label={`Relationship label for ${link.name}`}
      className="w-36 py-1.5"
      value={value}
      placeholder="e.g. Son"
      maxLength={40}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => value !== (link.relationshipLabel || '') && onSave(value)}
    />
  );
}

export default function CaretakerManagement() {
  const { user, refreshMe } = useAuth();
  const base = `/patients/${user.id}/caretakers`;
  const { data, error, loading, reload } = useApi(base);
  const [contact, setContact] = useState('');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(null);
  const action = useAction();

  const run = (fn) =>
    action.run(async () => {
      await fn();
      await Promise.all([reload(), refreshMe()]);
    });

  if (loading && !data) return <Loading />;
  if (error) return <ErrorNote>{error}</ErrorNote>;
  const { limits, counts } = data;
  const atCap = counts.linked + counts.outgoingPending >= limits.maxTotal;
  const primaryFull = counts.primary >= limits.maxPrimary;

  return (
    <div className="stagger space-y-6">
      <PageHeader
        title="Your Caretakers"
        action={
          <div className="sm:text-right">
            <button className="btn-primary" disabled={atCap} onClick={() => setAdding((a) => !a)}>
              <Plus className="size-4" aria-hidden /> Add caretaker
            </button>
            {atCap && <DisabledReason>Maximum of 3. Remove one to add another.</DisabledReason>}
          </div>
        }
      >
        Caretakers are alerted if you miss a dose. Primary caretakers (up to 2) are contacted first; others are the backup.
      </PageHeader>

      {adding && !atCap && (
        <Section title="Invite a caretaker">
          <form
            className="flex flex-col gap-3 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                await api.post(base, { contact });
                setContact('');
                setAdding(false);
              });
            }}
          >
            <input className="flex-1" aria-label="Caretaker email, phone or Profile ID" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Email, mobile number or Profile ID" />
            <button className="btn-primary" disabled={!contact.trim() || action.busy}>
              Send invite
            </button>
          </form>
          <p className="mt-2 text-sm text-muted">
            A Profile ID (shown in their account menu, like MM-7K3P-Q9XA) reaches them directly. With an email or phone they get a link to accept. They
            start with read-only access; you decide the rest.
          </p>
        </Section>
      )}

      <ErrorNote>{action.error}</ErrorNote>

      {data.incoming.length > 0 && (
        <Section title="Pending requests" className="border-info/40">
          <ul className="divide-y divide-line">
            {data.incoming.map((r) => (
              <li key={r.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-medium">
                    {r.name} <span className="font-mono text-sm font-normal text-muted">{r.profileId}</span>
                  </p>
                  <p className="text-sm text-muted">
                    {r.confirmInvite
                      ? `Accepted the invite you sent to ${r.sentTo}, from ${r.email}. Is this the person you meant?`
                      : `${r.email} · asked to be your caretaker`}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:flex">
                  <button className="btn-secondary" disabled={action.busy} onClick={() => run(() => api.post(`${base}/${r.id}/respond`, { approve: false }))}>
                    {r.confirmInvite ? "No, that's not them" : 'Decline'}
                  </button>
                  <button className="btn-primary" disabled={action.busy} onClick={() => run(() => api.post(`${base}/${r.id}/respond`, { approve: true }))}>
                    {r.confirmInvite ? 'Yes, confirm' : 'Approve'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Linked caretakers">
        {data.linked.length === 0 ? (
          <EmptyState icon={HeartHandshake} title="No caretakers yet">Invite someone you trust to be alerted if you miss a dose.</EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {data.linked.map((l) => (
              <li key={l.id} className="grid gap-4 py-4 lg:grid-cols-[1fr_auto_auto_auto_auto] lg:items-center">
                <div>
                  <p className="font-medium">{l.name}</p>
                  <p className="text-sm text-muted">
                    <span className="font-mono">{l.profileId}</span> · {l.email}
                  </p>
                </div>
                <LabelInput link={l} onSave={(relationshipLabel) => run(() => api.patch(`${base}/${l.id}`, { relationshipLabel }))} />
                <Segmented
                  size="sm"
                  label={`Access for ${l.name}`}
                  value={l.accessLevel}
                  disabled={action.busy}
                  onChange={(v) => run(() => api.patch(`${base}/${l.id}`, { accessLevel: v }))}
                  options={[['read_only', 'Read-only'], ['edit', 'Edit']]}
                />
                <div>
                  <Toggle
                    label="Primary"
                    checked={l.isPrimary}
                    disabled={action.busy || (!l.isPrimary && primaryFull)}
                    onChange={(isPrimary) => run(() => api.patch(`${base}/${l.id}`, { isPrimary }))}
                  />
                  {!l.isPrimary && primaryFull && <DisabledReason>Two are already primary.</DisabledReason>}
                </div>
                <button className="btn-quiet text-missed" onClick={() => setRemoving(l)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-4 text-sm text-muted">
          Edit access lets a caretaker confirm doses, adjust reminder times, update your contact details, and add, change or discontinue the
          medications you added. Medications a care provider prescribed can only be changed by care providers.
        </p>
      </Section>

      {data.outgoing.length > 0 && (
        <Section title="Invites you've sent">
          <ul className="divide-y divide-line">
            {data.outgoing.map((o) => (
              <li key={o.id} className="flex items-center justify-between gap-3 py-3">
                <span>
                  {o.name || o.contact} <span className="text-sm text-muted">· waiting for them to accept</span>
                </span>
                <button className="btn-quiet" onClick={() => run(() => api.delete(`${base}/${o.id}`))}>
                  Cancel
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <ConfirmDialog
        open={Boolean(removing)}
        title={`Remove ${removing?.name}?`}
        confirmLabel="Remove caretaker"
        danger
        busy={action.busy}
        onCancel={() => setRemoving(null)}
        onConfirm={() => run(() => api.delete(`${base}/${removing.id}`)).then(() => setRemoving(null))}
      >
        <p>Their access ends immediately and they'll stop receiving alerts about you.</p>
      </ConfirmDialog>
    </div>
  );
}
