import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CalendarCheck,
  CheckCheck,
  CircleAlert,
  Clock,
  HeartHandshake,
  Info,
  PhoneOff,
  Pill,
  TrendingUp,
} from 'lucide-react';
import { api } from '../../api/client.js';
import { usePatientScope } from '../../context/PatientScope.jsx';
import { useApi, useAction } from '../../hooks/useApi.js';
import DoseRow, { OPEN } from '../../components/DoseRow.jsx';
import CareForStrip from '../../components/CareForStrip.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { EmptyState, ErrorNote, Loading, PageHeader, StatCard } from '../../components/ui.jsx';
import { formatTimeShort } from '../../utils/format.js';

const ALERTS = {
  missed: { icon: CircleAlert, cls: 'border-missed/20 bg-missed-soft text-missed' },
  delivery_failed: { icon: AlertTriangle, cls: 'border-caution/25 bg-caution-soft text-caution' },
  no_channel: { icon: PhoneOff, cls: 'border-caution/25 bg-caution-soft text-caution', link: '/settings', cta: 'Fix' },
  refill: { icon: Pill, cls: 'border-info/20 bg-info-soft text-info' },
  pending_requests: { icon: Info, cls: 'border-info/20 bg-info-soft text-info', link: '/caretakers', cta: 'Review' },
  no_caretaker: { icon: HeartHandshake, cls: 'border-line bg-card text-ink-soft', link: '/caretakers', cta: 'Add one' },
};


function greeting(zone) {
  const h = Number(new Intl.DateTimeFormat('en-CA', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

// Doses at the same time are one reminder, so show them as one group.
function groupByTime(doses) {
  const groups = new Map();
  for (const d of doses) {
    if (!groups.has(d.scheduledTime)) groups.set(d.scheduledTime, []);
    groups.get(d.scheduledTime).push(d);
  }
  return [...groups.entries()];
}

export default function PatientDashboard() {
  const { patientId, patient, caps, relation, isOwn, base, viewerZone } = usePatientScope();
  const { user, contexts } = useAuth();
  const caresForSomeone = contexts.some((c) => c.type === 'caretaker' && c.patients?.length);
  const { data, error, loading, reload } = useApi(`/patients/${patientId}/summary`);
  const action = useAction();

  // Keep delivery status and dose states current while the page is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now());
      reload();
    }, 30000);
    return () => clearInterval(t);
  }, [reload]);

  const act = (dose, verb) =>
    action.run(async () => {
      await api.post(`/patients/${patientId}/doses/${dose.id}/${verb}`);
      await reload();
    });

  if (loading && !data) return <Loading />;
  if (error) return <ErrorNote>{error}</ErrorNote>;

  const first = patient.name.split(' ')[0];
  const today = data.today;
  const taken = today.filter((d) => d.state === 'confirmed').length;
  const next = today.find((d) => OPEN.includes(d.state));
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: viewerZone, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());

  return (
    <div className="stagger space-y-6">
      <PageHeader eyebrow={date} title={isOwn ? `${greeting(viewerZone)}, ${first}` : `${first}'s day`} />

      {data.alerts.length > 0 && (
        <ul className="space-y-2" aria-label="Alerts">
          {data.alerts.map((a) => {
            const style = ALERTS[a.kind] || ALERTS.no_caretaker;
            return (
              <li key={a.kind + a.message} className={`flex items-center gap-3 rounded-xl border px-4 py-3 ${style.cls}`}>
                <style.icon className="size-5 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 text-sm sm:text-base">{a.message}</span>
                {isOwn && style.link && (
                  <Link to={`/me${style.link}`} className="shrink-0 text-sm font-medium underline-offset-4 hover:underline">
                    {style.cta}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {isOwn && caresForSomeone && <CareForStrip />}

      <div className="grid grid-cols-3 gap-2 sm:gap-4">
        <StatCard
          label="Today"
          icon={CalendarCheck}
          tone="taken"
          value={today.length ? `${taken} of ${today.length}` : '—'}
          detail={today.length ? 'doses taken' : 'nothing scheduled'}
        >
          {today.length > 0 && (
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-paper" aria-hidden>
              <div className="h-full rounded-full bg-taken transition-all" style={{ width: `${(taken / today.length) * 100}%` }} />
            </div>
          )}
        </StatCard>
        <StatCard
          label="Next dose"
          icon={Clock}
          tone="info"
          value={next ? formatTimeShort(next.scheduledTime, viewerZone) : 'All done'}
          detail={next ? next.medication.name : 'for today'}
        />
        <StatCard
          label="This month"
          icon={TrendingUp}
          value={data.snapshot.rate == null ? '—' : `${Math.round(data.snapshot.rate)}%`}
          detail={data.snapshot.counted ? `${data.snapshot.onTime} of ${data.snapshot.counted} on time` : 'no doses recorded yet'}
        />
      </div>

      <section className="card">
        <div className="flex items-center justify-between border-b border-line px-4 py-3.5 sm:px-6">
          <h2 className="text-lg">Today's schedule</h2>
          <Link to={`${base}/reports`} className="flex items-center gap-1 text-sm text-brand hover:underline">
            Full report <ArrowRight className="size-4" aria-hidden />
          </Link>
        </div>
        <div className="p-4 sm:p-6">
          <ErrorNote>{action.error}</ErrorNote>
          {today.length === 0 ? (
            <EmptyState
              icon={Pill}
              title="Nothing scheduled today"
              action={
                caps.editMedications && (
                  <Link to={`${base}/medications/new`} className="btn-primary">
                    Add a medication
                  </Link>
                )
              }
            >
              Scheduled doses will appear here.
            </EmptyState>
          ) : (
            <ol className="relative space-y-5 before:absolute before:top-2 before:bottom-2 before:left-[0.4375rem] before:w-px before:bg-line sm:before:left-[5.4375rem]">
              {groupByTime(today).map(([time, doses]) => {
                const dot = doses.some((d) => ['missed', 'delivery_failed'].includes(d.state))
                  ? 'bg-missed ring-missed/30'
                  : doses.every((d) => ['confirmed', 'skipped'].includes(d.state))
                    ? 'bg-taken ring-taken/30'
                    : 'bg-card ring-line-strong';
                return (
                  <li key={time} className="relative grid gap-2 pl-7 sm:grid-cols-[4.5rem_1fr] sm:gap-6 sm:pl-0">
                    <span
                      aria-hidden
                      className={`absolute top-1.5 left-0 size-3.75 rounded-full border-2 border-card ring-1 sm:left-[5rem] ${
                        dot
                      }`}
                    />
                    <time dateTime={time} className="text-sm font-medium text-ink-soft sm:pt-0.5 sm:text-right">
                      {formatTimeShort(time, viewerZone)}
                    </time>
                    <div className="space-y-2 sm:pl-6">
                      {caps.confirmDoses && doses.filter((d) => ['reminded', 'snoozed'].includes(d.state)).length > 1 && (
                        <button
                          className="btn-secondary min-h-9 w-full px-3 text-sm sm:w-auto"
                          disabled={action.busy}
                          onClick={() =>
                            action.run(async () => {
                              for (const d of doses.filter((x) => ['reminded', 'snoozed'].includes(x.state))) {
                                await api.post(`/patients/${patientId}/doses/${d.id}/confirm`);
                              }
                              await reload();
                            })
                          }
                        >
                          <CheckCheck className="size-4" aria-hidden /> Mark all {doses.filter((d) => ['reminded', 'snoozed'].includes(d.state)).length} taken
                        </button>
                      )}
                      <ul className="space-y-2">
                        {doses.map((dose) => (
                          <DoseRow
                            key={dose.id}
                            dose={dose}
                            base={base}
                            zone={viewerZone}
                            viewerId={user.id}
                            caps={caps}
                            relation={relation}
                            maxSnoozes={data.limits?.maxSnoozes ?? 2}
                            busy={action.busy}
                            onAction={act}
                            now={now}
                          />
                        ))}
                      </ul>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          {!isOwn && <p className="mt-4 text-sm text-muted">Times are shown in your timezone ({viewerZone}).</p>}
        </div>
      </section>
    </div>
  );
}
