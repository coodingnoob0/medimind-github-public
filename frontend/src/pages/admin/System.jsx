import { useEffect } from 'react';
import { AlertTriangle, Mail, Play } from 'lucide-react';
import { api } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApi, useAction } from '../../hooks/useApi.js';
import { ErrorNote, Loading, PageHeader, Section, StatCard } from '../../components/ui.jsx';
import { formatDateTime, relativeTime } from '../../utils/format.js';
import { HealthChip, JOB_LABELS } from './shared.jsx';

const ACTION_WORDS = {
  'account.disabled': 'disabled',
  'account.enabled': 'enabled',
  'account.deleted': 'deleted',
  'provider.revoked': 'removed care provider access for',
  'job.run': 'ran a job:',
  'demo.skip': 'skipped ahead (demo controls) for',
  'admin.created': 'added an admin account:',
  'mfa.reset': 'turned off two-step login for',
  'demo.run': 'ran the reminder jobs (demo controls)',
};

// Scheduled jobs, the message pipeline, internal ops alerts, and the admin
// activity log. Refreshes every 15 seconds.
export default function AdminSystem() {
  const { user } = useAuth();
  const jobs = useApi('/admin/jobs');
  const overview = useApi('/admin/overview');
  const alerts = useApi('/admin/ops-alerts');
  const log = useApi('/admin/log');
  const action = useAction();
  const reloadJobs = jobs.reload;
  const reloadOverview = overview.reload;

  useEffect(() => {
    const t = setInterval(() => {
      reloadJobs();
      reloadOverview();
    }, 15000);
    return () => clearInterval(t);
  }, [reloadJobs, reloadOverview]);

  const runNow = (name) =>
    action.run(async () => {
      await api.post(`/admin/jobs/${name}/run`);
      await Promise.all([jobs.reload(), log.reload()]);
    });

  const m = overview.data?.messages;
  return (
    <div className="stagger space-y-6">
      <PageHeader title="System">Scheduled jobs, the text and call pipeline, and alerts for the team.</PageHeader>

      {m && (
        <div className="grid grid-cols-3 gap-2 sm:gap-4">
          <StatCard label="Sent, last 24 h" value={m.sent24h} detail="texts and calls" />
          <StatCard label="Failed, last 24 h" value={m.failed24h} tone={m.failed24h ? 'missed' : 'taken'} detail={m.failed24h ? 'see ops alerts' : 'none'} />
          <StatCard label="In the queue" value={m.queued} tone="info" detail="waiting to send" />
        </div>
      )}

      <Section title="Scheduled jobs" description="These run on their own. Run now queues an extra run straight away.">
        <ErrorNote>{jobs.error || action.error}</ErrorNote>
        {jobs.loading && !jobs.data && <Loading />}
        {jobs.data && !jobs.data.running && (
          <p className="mb-3 flex items-center gap-2 rounded-lg bg-caution-soft px-3 py-2 text-sm text-caution">
            <AlertTriangle className="size-4 shrink-0" aria-hidden />
            The scheduler isn't running in this server process{jobs.data.jobsEnabled ? '' : ' (JOBS_ENABLED=false)'}: nothing below will run.
          </p>
        )}
        {jobs.data && (
          <ul className="divide-y divide-line">
            {jobs.data.jobs.map((j) => (
              <li key={j.name} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {JOB_LABELS[j.name] || j.name} <HealthChip health={j.health} />
                  </p>
                  <p className="text-sm text-muted">
                    <span className="font-mono text-xs">{j.name}</span> · every {j.interval}
                    {j.lastFinishedAt && ` · last ran ${relativeTime(j.lastFinishedAt)}`}
                    {j.nextRunAt && ` · next ${relativeTime(j.nextRunAt)}`}
                  </p>
                  {j.health === 'failing' && (
                    <p className="mt-1 text-sm text-missed">
                      Failed {j.failCount} time{j.failCount > 1 ? 's' : ''}
                      {j.failedAt && `, last ${formatDateTime(j.failedAt, user.timezone)}`}: {j.failReason}
                    </p>
                  )}
                </div>
                <button
                  className="btn-secondary min-h-9 self-start px-3 text-sm sm:self-center"
                  disabled={action.busy || !jobs.data.running}
                  title={jobs.data.running ? undefined : 'The scheduler is not running'}
                  onClick={() => runNow(j.name)}
                >
                  <Play className="size-3.5" aria-hidden /> Run now
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Ops alerts" description="Pipeline problems for the development team. Patients and caretakers never see these.">
        {!alerts.data?.alerts.length ? (
          <p className="text-sm text-muted">No alerts.</p>
        ) : (
          <ul className="divide-y divide-line">
            {alerts.data.alerts.map((a) => (
              <li key={a.id} className="py-2.5">
                <p className="text-sm">
                  <span className="font-mono text-xs text-missed">{a.kind}</span> <span className="text-muted">· {relativeTime(a.at)}</span>
                  {a.emailed && (
                    <span className="ml-2 inline-flex items-center gap-1 text-xs text-muted">
                      <Mail className="size-3" aria-hidden /> emailed
                    </span>
                  )}
                </p>
                <p className="text-sm text-ink-soft">{a.message}</p>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Admin activity" description="Every admin action, newest first.">
        {!log.data?.entries.length ? (
          <p className="text-sm text-muted">No admin actions yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {log.data.entries.map((e) => (
              <li key={e.id} className="py-2.5 text-sm">
                <span className="font-medium">{e.actor || 'An admin'}</span> {ACTION_WORDS[e.action] || e.action}{' '}
                {e.target?.name ? (
                  <span className="font-medium">
                    {e.target.name} <span className="font-normal text-muted">({e.target.email})</span>
                  </span>
                ) : (
                  <span className="font-medium">{JOB_LABELS[e.details?.job] || e.details?.job}</span>
                )}
                {e.details?.reason && <span className="text-muted">: "{e.details.reason}"</span>}
                <span className="block text-xs text-muted">{formatDateTime(e.at, user.timezone)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
