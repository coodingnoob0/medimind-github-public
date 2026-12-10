import { Link } from 'react-router-dom';
import { ArrowRight, ClipboardList, Cog, MessageSquare, ShieldAlert, Stethoscope, Users } from 'lucide-react';
import { useApi } from '../../hooks/useApi.js';
import { ErrorNote, Loading, PageHeader, StatCard } from '../../components/ui.jsx';

// Admin home: counts at a glance and anything that needs action.
export default function AdminOverview() {
  const { data, error, loading } = useApi('/admin/overview');
  if (loading && !data) return <Loading />;
  if (error) return <ErrorNote>{error}</ErrorNote>;
  const { accounts, pendingRequests, messages, opsAlerts24h, jobs } = data;

  const attention = [
    pendingRequests > 0 && { icon: ClipboardList, text: `${pendingRequests} care provider request${pendingRequests > 1 ? 's' : ''} waiting for review`, to: '/admin/requests', tone: 'info' },
    !jobs.running && { icon: Cog, text: "The scheduler isn't running: no reminders are being sent", to: '/admin/system', tone: 'missed' },
    jobs.problems > 0 && { icon: Cog, text: `${jobs.problems} scheduled job${jobs.problems > 1 ? 's are' : ' is'} failing or overdue`, to: '/admin/system', tone: 'missed' },
    messages.failed24h > 0 && { icon: MessageSquare, text: `${messages.failed24h} text${messages.failed24h > 1 ? 's or calls' : ' or call'} failed in the last 24 hours`, to: '/admin/system', tone: 'caution' },
    opsAlerts24h > 0 && { icon: ShieldAlert, text: `${opsAlerts24h} ops alert${opsAlerts24h > 1 ? 's' : ''} in the last 24 hours`, to: '/admin/system', tone: 'caution' },
  ].filter(Boolean);
  const tones = {
    info: 'border-info/20 bg-info-soft text-info',
    caution: 'border-caution/25 bg-caution-soft text-caution',
    missed: 'border-missed/20 bg-missed-soft text-missed',
  };

  return (
    <div className="stagger space-y-6">
      <PageHeader title="Admin overview" />

      {attention.length > 0 ? (
        <ul className="space-y-2" aria-label="Needs attention">
          {attention.map((a) => (
            <li key={a.text}>
              <Link to={a.to} className={`flex items-center gap-3 rounded-xl border px-4 py-3 hover:opacity-90 ${tones[a.tone]}`}>
                <a.icon className="size-5 shrink-0" aria-hidden />
                <span className="flex-1">{a.text}</span>
                <ArrowRight className="size-4 shrink-0" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="flex items-center gap-2 rounded-xl border border-taken/20 bg-taken-soft px-4 py-3 text-taken">
          Nothing needs attention right now.
        </p>
      )}

      <div className="grid grid-cols-2 gap-2 sm:gap-4 lg:grid-cols-4">
        <Link to="/admin/accounts" className="contents">
          <StatCard label="Accounts" icon={Users} value={accounts.total} detail={`${accounts.active} active · ${accounts.pendingVerification} unverified`} />
        </Link>
        <StatCard label="Disabled" icon={Users} tone="missed" value={accounts.disabled} detail="can't sign in" />
        <StatCard label="Care providers" icon={Stethoscope} tone="info" value={accounts.providers} detail={`${pendingRequests} request${pendingRequests === 1 ? '' : 's'} pending`} />
        <StatCard label="Texts and calls, 24 h" icon={MessageSquare} tone="taken" value={messages.sent24h} detail={`${messages.failed24h} failed · ${messages.queued} queued`} />
      </div>
    </div>
  );
}
