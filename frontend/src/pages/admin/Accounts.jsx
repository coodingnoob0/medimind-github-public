import { useEffect, useState } from 'react';
import { Ban, ChevronLeft, ChevronRight, KeyRound, Search, ShieldOff, Trash2, UserCheck, UserPlus, Users } from 'lucide-react';
import { api } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApi, useAction } from '../../hooks/useApi.js';
import ProfileId from '../../components/ProfileId.jsx';
import { ConfirmDialog, EmptyState, ErrorNote, Field, Loading, PageHeader, Segmented } from '../../components/ui.jsx';
import { formatDate, relativeTime } from '../../utils/format.js';
import { RoleChips, RowMenu, StatusChip } from './shared.jsx';

// Every account: identity and relationships only, never health data.
// Any admin can add another admin; only the main admin (ADMIN_EMAIL) can
// change admin accounts, and nobody changes their own here.

const ROLES = [
  ['all', 'All'],
  ['patient', 'Patients'],
  ['caretaker', 'Caretakers'],
  ['provider', 'Care providers'],
  ['admin', 'Admins'],
  ['none', 'No role yet'],
];
const STATUSES = [
  ['all', 'Any status'],
  ['active', 'Active'],
  ['pending_verification', 'Unverified'],
  ['disabled', 'Disabled'],
];

function linksSummary(a) {
  const parts = [];
  if (a.links.caretakers) parts.push(`${a.links.caretakers} caretaker${a.links.caretakers > 1 ? 's' : ''}`);
  if (a.links.caringFor) parts.push(`cares for ${a.links.caringFor}`);
  if (a.links.providerPatients) parts.push(`${a.links.providerPatients} patient${a.links.providerPatients > 1 ? 's' : ''}`);
  return parts.join(' · ') || '—';
}

export default function AdminAccounts() {
  const { user } = useAuth();
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [role, setRole] = useState('all');
  const [status, setStatus] = useState('all');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState(null); // { kind, account }
  const [reason, setReason] = useState('');
  const [confirmEmail, setConfirmEmail] = useState('');
  const [newAdmin, setNewAdmin] = useState({ firstName: '', lastName: '', email: '', password: '' });
  const action = useAction();

  // Search as you type, without a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const { data, error, loading, reload } = useApi('/admin/accounts', { q, role, status, page });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  const open = (kind, account) => {
    setReason('');
    setConfirmEmail('');
    setNewAdmin({ firstName: '', lastName: '', email: '', password: '' });
    action.setError(null);
    setDialog({ kind, account });
  };
  const run = (fn) =>
    action.run(async () => {
      await fn();
      setDialog(null);
      await reload();
    });

  const menu = (a) =>
    !a.manageable
      ? []
      : [
          a.status === 'disabled'
            ? { label: 'Enable account', icon: UserCheck, onClick: () => run(() => api.post(`/admin/accounts/${a.id}/enable`)) }
            : { label: 'Disable account', icon: Ban, onClick: () => open('disable', a) },
          a.roles.includes('provider') && { label: 'Remove care provider access', icon: ShieldOff, onClick: () => open('revoke', a) },
          a.mfa && { label: 'Turn off two-step login', icon: KeyRound, onClick: () => open('reset-mfa', a) },
          { label: 'Delete permanently', icon: Trash2, danger: true, onClick: () => open('delete', a) },
        ];

  const d = dialog?.account;
  return (
    <div className="stagger space-y-5">
      <PageHeader
        title="Accounts"
        action={
          <button className="btn-secondary" onClick={() => open('add-admin', null)}>
            <UserPlus className="size-4" aria-hidden /> Add admin
          </button>
        }
      >
        Everyone with a MediMind account. You see who they are and how they're linked, never their health information.
      </PageHeader>

      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input className="pl-9!" type="search" aria-label="Search accounts" placeholder="Search by name, email or Profile ID" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
            <div className="flex w-max gap-1.5" role="tablist" aria-label="Role">
              {ROLES.map(([v, label]) => (
                <button
                  key={v}
                  role="tab"
                  aria-selected={role === v}
                  onClick={() => {
                    setRole(v);
                    setPage(1);
                  }}
                  className={`min-h-9 rounded-full border px-3.5 text-sm font-medium transition-colors ${role === v ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-card text-ink-soft hover:bg-paper'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <select aria-label="Status" className="sm:w-44" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            {STATUSES.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <ErrorNote>{error || (!dialog && action.error)}</ErrorNote>
      {loading && !data && <Loading />}
      {data && data.items.length === 0 && <EmptyState icon={Users} title="No accounts match" />}

      {data && data.items.length > 0 && (
        <div className="card overflow-hidden">
          <ul className="divide-y divide-line md:hidden">
            {data.items.map((a) => (
              <li key={a.id} className="flex items-start gap-3 p-4">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="font-medium">
                    {a.name} {a.isYou && <span className="text-sm font-normal text-muted">(you)</span>}
                  </p>
                  <p className="truncate text-sm text-muted">{a.email}</p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <StatusChip status={a.status} />
                    <RoleChips roles={a.roles} />
                  </div>
                  <p className="text-xs text-muted">
                    {a.profileId} · joined {formatDate(a.createdAt, user.timezone)}
                  </p>
                </div>
                <RowMenu label={`Actions for ${a.name}`} items={menu(a)} />
              </li>
            ))}
          </ul>
          <table className="hidden w-full text-left md:table">
            <thead className="border-b border-line bg-paper/60">
              <tr className="text-sm text-muted">
                <th className="px-4 py-3 font-medium">Account</th>
                <th className="px-4 py-3 font-medium">Roles</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Links</th>
                <th className="px-4 py-3 font-medium">Last login</th>
                <th className="w-12 px-2 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.items.map((a) => (
                <tr key={a.id} className={a.status === 'disabled' ? 'bg-paper/60' : ''}>
                  <td className="px-4 py-3 align-top">
                    <p className="font-medium">
                      {a.name} {a.isYou && <span className="text-sm font-normal text-muted">(you)</span>}
                    </p>
                    <p className="text-sm text-muted">{a.email}</p>
                    <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
                      <ProfileId value={a.profileId} />
                      {a.phone && <span>· {a.phone}</span>}
                      {a.practice && <span>· {a.practice}</span>}
                    </div>
                  </td>
                  <td className="px-4 py-3 align-top">
                    <RoleChips roles={a.roles} />
                  </td>
                  <td className="px-4 py-3 align-top">
                    <StatusChip status={a.status} />
                  </td>
                  <td className="px-4 py-3 align-top text-sm text-ink-soft">{linksSummary(a)}</td>
                  <td className="px-4 py-3 align-top text-sm text-ink-soft">
                    {a.lastLoginAt ? relativeTime(a.lastLoginAt) : 'Never'}
                    <span className="block text-xs text-muted">joined {formatDate(a.createdAt, user.timezone)}</span>
                  </td>
                  <td className="px-2 py-3 align-top">
                    <RowMenu label={`Actions for ${a.name}`} items={menu(a)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex items-center justify-between border-t border-line px-4 py-3 text-sm text-muted">
            <span>
              {(data.page - 1) * data.pageSize + 1}–{Math.min(data.page * data.pageSize, data.total)} of {data.total}
            </span>
            <div className="flex gap-1">
              <button className="btn-quiet min-h-9 px-2" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">
                <ChevronLeft className="size-4" />
              </button>
              <button className="btn-quiet min-h-9 px-2" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} aria-label="Next page">
                <ChevronRight className="size-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={dialog?.kind === 'add-admin'}
        title="Add an admin"
        confirmLabel="Add admin"
        busy={action.busy}
        confirmDisabled={!newAdmin.firstName.trim() || !newAdmin.lastName.trim() || !newAdmin.email.trim() || newAdmin.password.length < 10}
        onCancel={() => setDialog(null)}
        onConfirm={() => run(() => api.post('/admin/admins', newAdmin))}
      >
        <p>
          The account works straight away with this email and password; no link is sent. Share the password with them safely. They can verify
          the email later under Settings → Contact methods, and change the password there.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="First name" htmlFor="admin-first">
            <input id="admin-first" value={newAdmin.firstName} onChange={(e) => setNewAdmin({ ...newAdmin, firstName: e.target.value })} />
          </Field>
          <Field label="Last name" htmlFor="admin-last">
            <input id="admin-last" value={newAdmin.lastName} onChange={(e) => setNewAdmin({ ...newAdmin, lastName: e.target.value })} />
          </Field>
        </div>
        <Field label="Email" htmlFor="admin-email" hint="Used to log in. A placeholder address works.">
          <input id="admin-email" type="email" autoComplete="off" value={newAdmin.email} onChange={(e) => setNewAdmin({ ...newAdmin, email: e.target.value })} />
        </Field>
        <Field label="Password" htmlFor="admin-password" hint="At least 10 characters.">
          <input id="admin-password" type="password" autoComplete="new-password" value={newAdmin.password} onChange={(e) => setNewAdmin({ ...newAdmin, password: e.target.value })} />
        </Field>
        <ErrorNote>{action.error}</ErrorNote>
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog?.kind === 'disable'}
        title={`Disable ${d?.name}?`}
        confirmLabel="Disable account"
        danger
        busy={action.busy}
        onCancel={() => setDialog(null)}
        onConfirm={() => run(() => api.post(`/admin/accounts/${d.id}/disable`, { reason }))}
      >
        <p>They're signed out everywhere and can't sign in. Their reminders and any alerts to them stop. Nothing is deleted; you can enable the account again.</p>
        <Field label="Reason" htmlFor="reason" optional hint="Kept in the admin activity log.">
          <textarea id="reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <ErrorNote>{action.error}</ErrorNote>
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog?.kind === 'reset-mfa'}
        title={`Turn off two-step login for ${d?.name}?`}
        confirmLabel="Turn off"
        busy={action.busy}
        onCancel={() => setDialog(null)}
        onConfirm={() => run(() => api.post(`/admin/accounts/${d.id}/reset-mfa`))}
      >
        <p>
          For someone who lost their phone and their recovery codes. They log in with just their password, then can set it up again in
          Settings. Confirm it's really them first, for example by calling the phone number on the account.
        </p>
        <ErrorNote>{action.error}</ErrorNote>
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog?.kind === 'revoke'}
        title={`Remove care provider access for ${d?.name}?`}
        confirmLabel="Remove access"
        danger
        busy={action.busy}
        onCancel={() => setDialog(null)}
        onConfirm={() => run(() => api.post(`/admin/accounts/${d.id}/revoke-provider`))}
      >
        <p>The account stays, as a normal account. Their links to patients end immediately and their alert rules stop. Medications they prescribed stay with the patients.</p>
        <ErrorNote>{action.error}</ErrorNote>
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        title={`Delete ${d?.name} permanently?`}
        confirmLabel="Delete permanently"
        danger
        busy={action.busy}
        confirmDisabled={confirmEmail.trim().toLowerCase() !== d?.email}
        onCancel={() => setDialog(null)}
        onConfirm={() => run(() => api.delete(`/admin/accounts/${d.id}`, { data: { confirmEmail } }))}
      >
        <p>
          This removes the account and everything that belongs to it: medications, dose history, messages, notifications, and every caretaker
          and care provider link. <span className="font-medium text-missed">It can't be undone.</span> Notes or changes they made on other
          patients' records stay with those patients.
        </p>
        <Field label={`Type ${d?.email} to confirm`} htmlFor="confirm-email">
          <input id="confirm-email" autoComplete="off" value={confirmEmail} onChange={(e) => setConfirmEmail(e.target.value)} />
        </Field>
        <ErrorNote>{action.error}</ErrorNote>
      </ConfirmDialog>
    </div>
  );
}
