import { useEffect, useState } from 'react';
import { AlertTriangle, FastForward, Play } from 'lucide-react';
import { api } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApi, useAction } from '../../hooks/useApi.js';
import { ErrorNote, Loading, PageHeader, Section } from '../../components/ui.jsx';
import { formatTime, relativeTime } from '../../utils/format.js';

const STATE_WORDS = { scheduled: 'Not reminded yet', reminded: 'Reminded', snoozed: 'Snoozed' };

// Demo controls: skip the waiting in the reminder timeline. Each skip makes
// one dose group's (or caretaker alert's) next step due now and runs the
// normal jobs, so what happens is exactly what would happen in real time.
// Refreshes every 5 seconds.
export default function AdminDemo() {
  const { user } = useAuth();
  const { data, error, loading, reload } = useApi('/admin/demo');
  const action = useAction();
  const [result, setResult] = useState(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => {
      reload();
      setNow(Date.now());
    }, 5000);
    return () => clearInterval(t);
  }, [reload]);

  const run = (fn) =>
    action.run(async () => {
      setResult(await fn());
      await reload();
    });
  const skip = (type, row) =>
    run(async () => {
      const r = await api.post('/admin/demo/skip', { type, id: row.id });
      return `${r.data.patient}: ${r.data.step} done.`;
    });
  const runJobs = () =>
    run(async () => {
      const r = await api.post('/admin/demo/run');
      return `Jobs ran: ${r.data.advanced} dose step${r.data.advanced === 1 ? '' : 's'}, ${r.data.sent} message${r.data.sent === 1 ? '' : 's'} sent.`;
    });

  const when = (at) => `${formatTime(at, user.timezone)} (${relativeTime(at, now)})`;
  const t = data?.timings;

  return (
    <div className="stagger space-y-6">
      <PageHeader
        title="Demo controls"
        action={
          <button className="btn-secondary" disabled={action.busy} onClick={runJobs}>
            <Play className="size-4" aria-hidden /> Run jobs now
          </button>
        }
      >
        Skip the waiting in the reminder timeline. Each skip runs the real reminder engine straight away.
      </PageHeader>

      <p className="flex items-start gap-2 rounded-lg bg-caution-soft px-3 py-2 text-sm text-caution">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        For demos with test accounts only. With Twilio on, skipping ahead sends real texts and calls. Every skip is in the admin
        activity log. Turn it off after the demo (remove ENABLE_DEMO_CONTROLS).
      </p>

      <ErrorNote>{error === 'Not found' ? 'Demo controls are off on this server (ENABLE_DEMO_CONTROLS).' : error || action.error}</ErrorNote>
      {result && <p className="rounded-lg bg-taken-soft px-3 py-2 text-sm text-taken">{result}</p>}
      {loading && !data && <Loading />}

      {data && (
        <>
          <Section title="Doses waiting" description="Open doses due in the next 6 hours, as the reminder groups they're sent in.">
            {!data.doses.length ? (
              <p className="text-sm text-muted">Nothing waiting. Add a medication for a patient a minute ahead, then come back.</p>
            ) : (
              <ul className="divide-y divide-line">
                {data.doses.map((d) => (
                  <li key={d.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">
                        {d.patient}{' '}
                        <span className="font-normal text-muted">
                          · {d.doses} dose{d.doses > 1 ? 's' : ''} at {formatTime(d.scheduledTime, user.timezone)}
                          {d.critical && ' · critical'} · {STATE_WORDS[d.state]}
                        </span>
                      </p>
                      <p className="text-sm text-ink-soft">
                        Next: {d.step} · {when(d.at)}
                      </p>
                    </div>
                    <button className="btn-primary min-h-9 self-start px-3 text-sm sm:self-center" disabled={action.busy} onClick={() => skip('dose', d)}>
                      <FastForward className="size-4" aria-hidden /> Skip ahead
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Caretaker alerts" description="Open alerts and the next rung of the ladder.">
            {!data.alerts.length ? (
              <p className="text-sm text-muted">No open alerts. Skip a dose past its deadline to start one.</p>
            ) : (
              <ul className="divide-y divide-line">
                {data.alerts.map((a) => (
                  <li key={a.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">
                        {a.patient}{' '}
                        <span className="font-normal text-muted">
                          · {a.doses} missed dose{a.doses > 1 ? 's' : ''}
                        </span>
                      </p>
                      <p className="text-sm text-ink-soft">
                        Next: {a.step}
                        {a.at && ` · ${when(a.at)}`}
                      </p>
                    </div>
                    <button className="btn-primary min-h-9 self-start px-3 text-sm sm:self-center" disabled={action.busy} onClick={() => skip('alert', a)}>
                      <FastForward className="size-4" aria-hidden /> Skip ahead
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {t && (
            <Section title="Real timings" description="What the skips replace. Times count from the dose time.">
              <table className="w-full text-sm">
                <thead className="text-left text-muted">
                  <tr>
                    <th className="py-1 font-medium" />
                    <th className="py-1 font-medium">Standard</th>
                    <th className="py-1 font-medium">Critical</th>
                  </tr>
                </thead>
                <tbody className="text-ink-soft">
                  <tr>
                    <td className="py-1">Follow-up if no reply</td>
                    <td>{t.standard.followUp} min</td>
                    <td>{t.critical.followUp} min</td>
                  </tr>
                  <tr>
                    <td className="py-1">Missed, caretakers alerted</td>
                    <td>{t.standard.missed} min</td>
                    <td>{t.critical.missed} min</td>
                  </tr>
                  <tr>
                    <td className="py-1">Each caretaker step (text, then call, then backup)</td>
                    <td colSpan={2}>{data.escalationStep} min apart</td>
                  </tr>
                </tbody>
              </table>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
