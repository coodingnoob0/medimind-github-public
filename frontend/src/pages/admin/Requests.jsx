import { useState } from 'react';
import { api } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApi, useAction } from '../../hooks/useApi.js';
import { ClipboardList } from 'lucide-react';
import { ConfirmDialog, EmptyState, ErrorNote, Field, Loading, PageHeader, Segmented } from '../../components/ui.jsx';
import { formatDate } from '../../utils/format.js';

// The admin's single job: the care provider access queue.
export function AdminRequests() {
  const { user } = useAuth();
  const [status, setStatus] = useState('pending');
  const { data, error, loading, reload } = useApi('/provider-requests', { status });
  const [rejecting, setRejecting] = useState(null);
  const [reason, setReason] = useState('');
  const action = useAction();

  const approve = (id) =>
    action.run(async () => {
      await api.post(`/provider-requests/${id}/approve`);
      await reload();
    });
  const reject = () =>
    action.run(async () => {
      await api.post(`/provider-requests/${rejecting.id}/reject`, { reason });
      setRejecting(null);
      setReason('');
      await reload();
    });

  return (
    <div className="stagger space-y-6">
      <PageHeader title="Care provider requests">
        Approving creates the account and emails a setup link right away.
      </PageHeader>
      <Segmented label="Status" value={status} onChange={setStatus} options={[['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected']]} />
      <ErrorNote>{error || action.error}</ErrorNote>
      {loading && !data && <Loading />}
      {data?.requests.length === 0 && <EmptyState icon={ClipboardList} title={`No ${status} requests`} />}
      {data?.requests.length > 0 && (
        <ul className="space-y-3">
          {data.requests.map((r) => (
            <li key={r.id} className="card flex flex-col gap-4 p-4 sm:p-5 md:flex-row md:items-center">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{r.name}</p>
                <p className="truncate text-sm text-muted">{r.email}</p>
                <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
                  <div>
                    <dt className="text-muted">Practice</dt>
                    <dd>{r.practice}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Identifier</dt>
                    <dd>{r.professionalId || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Submitted</dt>
                    <dd>{formatDate(r.submittedAt, user.timezone)}</dd>
                  </div>
                </dl>
              </div>
              {r.status === 'pending' ? (
                <div className="grid grid-cols-2 gap-2 md:flex">
                  <button className="btn-danger" disabled={action.busy} onClick={() => setRejecting(r)}>
                    Reject
                  </button>
                  <button className="btn-primary" disabled={action.busy} onClick={() => approve(r.id)}>
                    Approve
                  </button>
                </div>
              ) : (
                <span className="text-sm text-muted capitalize">
                  {r.status} {r.reviewedAt && formatDate(r.reviewedAt, user.timezone)}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog open={Boolean(rejecting)} title={`Reject ${rejecting?.name}?`} confirmLabel="Reject request" danger busy={action.busy} onCancel={() => setRejecting(null)} onConfirm={reject}>
        <p>No account will be created. They'll be notified by email.</p>
        <Field label="Reason (optional, included in the email)" htmlFor="reason">
          <textarea id="reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </ConfirmDialog>
    </div>
  );
}
