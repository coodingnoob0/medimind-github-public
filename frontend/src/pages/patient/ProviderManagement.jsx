import { useState } from 'react';
import { api } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApi, useAction } from '../../hooks/useApi.js';
import { ConfirmDialog, EmptyState, ErrorNote, Loading, PageHeader, Section } from '../../components/ui.jsx';

// Patients never initiate provider links; providers do, and the patient
// approves here. So there's no "Add provider" button.
export default function ProviderManagement() {
  const { user, refreshMe } = useAuth();
  const base = `/patients/${user.id}/providers`;
  const { data, error, loading, reload } = useApi(base);
  const [unlinking, setUnlinking] = useState(null);
  const action = useAction();
  const run = (fn) =>
    action.run(async () => {
      await fn();
      await Promise.all([reload(), refreshMe()]);
    });

  if (loading && !data) return <Loading />;
  if (error) return <ErrorNote>{error}</ErrorNote>;
  return (
    <div className="stagger space-y-6">
      <PageHeader title="Your Care Providers">
        Care providers send you a request to link. Once approved they can view your medications and adherence, and manage medications they
        prescribe.
      </PageHeader>
      <ErrorNote>{action.error}</ErrorNote>
      {data.incoming.length > 0 && (
        <Section title="Pending requests" className="border-info/40">
          <ul className="divide-y divide-line">
            {data.incoming.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-medium">{r.name}</p>
                  <p className="text-sm text-muted">{r.practice}</p>
                </div>
                <div className="flex gap-2">
                  <button className="btn-primary py-1.5" disabled={action.busy} onClick={() => run(() => api.post(`${base}/${r.id}/respond`, { approve: true }))}>
                    Approve
                  </button>
                  <button className="btn-secondary py-1.5" disabled={action.busy} onClick={() => run(() => api.post(`${base}/${r.id}/respond`, { approve: false }))}>
                    Decline
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {data.waiting?.length > 0 && (
        <Section title="Waiting for confirmation">
          <ul className="divide-y divide-line">
            {data.waiting.map((p) => (
              <li key={p.id} className="py-3">
                <p className="font-medium">{p.name}</p>
                <p className="text-sm text-muted">You accepted their invite from a different account. {p.name} will confirm it's you.</p>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Linked providers">
        {data.linked.length === 0 ? (
          <EmptyState title="No linked care providers">When your care provider sends a request, it will appear above for you to approve.</EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {data.linked.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-medium">{p.name}</p>
                  <p className="text-sm text-muted">{p.practice}</p>
                </div>
                <button className="btn-quiet text-missed" onClick={() => setUnlinking(p)}>
                  Unlink
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <ConfirmDialog
        open={Boolean(unlinking)}
        title={`Unlink ${unlinking?.name}?`}
        confirmLabel="Unlink"
        danger
        busy={action.busy}
        onCancel={() => setUnlinking(null)}
        onConfirm={() => run(() => api.delete(`${base}/${unlinking.id}`)).then(() => setUnlinking(null))}
      >
        <p>Medications this provider prescribed stay on your list, with their reminders. Only their access and future edit rights end.</p>
      </ConfirmDialog>
    </div>
  );
}
