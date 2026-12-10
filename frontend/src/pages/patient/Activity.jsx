import { useState } from 'react';
import {
  Cog,
  Eye,
  HeartHandshake,
  History,
  MessageSquare,
  Phone,
  Pill,
  UserCog,
  CircleCheck,
} from 'lucide-react';
import { api, errorMessage } from '../../api/client.js';
import { usePatientScope } from '../../context/PatientScope.jsx';
import { useApi } from '../../hooks/useApi.js';
import { EmptyState, ErrorNote, Loading, PageHeader } from '../../components/ui.jsx';
import { formatTimeShort } from '../../utils/format.js';

// The patient's own activity trail: changes to their record (who, what,
// how), every text and call sent about them, replies by text and what
// MediMind made of them, and when other people viewed their information.

const FILTERS = [
  ['all', 'All'],
  ['doses', 'Doses'],
  ['medications', 'Medications'],
  ['sharing', 'Sharing'],
  ['messages', 'Texts & calls'],
  ['views', 'Views'],
  ['account', 'Account'],
];

const TYPE_ICON = {
  doses: { icon: CircleCheck, tone: 'bg-taken-soft text-taken' },
  medications: { icon: Pill, tone: 'bg-brand-soft text-brand' },
  sharing: { icon: HeartHandshake, tone: 'bg-info-soft text-info' },
  account: { icon: UserCog, tone: 'bg-paper text-ink-soft' },
  messages: { icon: MessageSquare, tone: 'bg-paper text-ink-soft' },
  views: { icon: Eye, tone: 'bg-caution-soft text-caution' },
};
const RELATION = { caretaker: 'caretaker', provider: 'care provider', self: '' };
const MSG_STATUS = {
  delivered: ['Delivered', 'bg-taken-soft text-taken'],
  completed: ['Answered', 'bg-taken-soft text-taken'],
  sent: ['Sent', 'bg-paper text-ink-soft'],
  queued: ['Queued', 'bg-paper text-ink-soft'],
  sending: ['Sending', 'bg-paper text-ink-soft'],
  'no-answer': ['Not answered', 'bg-caution-soft text-caution'],
  busy: ['Busy', 'bg-caution-soft text-caution'],
  failed: ['Failed', 'bg-missed-soft text-missed'],
  undelivered: ['Not delivered', 'bg-missed-soft text-missed'],
  canceled: ['Cancelled', 'bg-paper text-muted'],
  received: ['Received', 'bg-info-soft text-info'],
};

function actorLine(item) {
  const a = item.actor;
  if (a.relation === 'system') return 'MediMind';
  if (a.isYou) return 'You';
  return [a.name, RELATION[a.relation]].filter(Boolean).join(' · ');
}

const dayKey = (d, zone) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
const dayLabel = (d, zone) => {
  const key = dayKey(d, zone);
  if (key === dayKey(Date.now(), zone)) return 'Today';
  if (key === dayKey(Date.now() - 864e5, zone)) return 'Yesterday';
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(d));
};

function ActivityItem({ item, zone }) {
  const [open, setOpen] = useState(false);
  const t = TYPE_ICON[item.type] || TYPE_ICON.account;
  const Icon = item.type === 'messages' && item.message?.channel === 'voice' ? Phone : item.actor.relation === 'system' && item.type !== 'messages' ? Cog : t.icon;
  const status = item.message && (MSG_STATUS[item.message.status] || [item.message.status, 'bg-paper text-ink-soft']);
  return (
    <li className="flex gap-3 py-3">
      <span className={`grid size-8 shrink-0 place-items-center rounded-full ${t.tone}`}>
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[0.9375rem] text-ink">{item.summary}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
          <span>{actorLine(item)}</span>
          <span aria-hidden>·</span>
          <time dateTime={item.at}>{formatTimeShort(item.at, zone)}</time>
          {item.view && item.view.requests > 1 && (
            <>
              <span aria-hidden>·</span>
              <span>
                {formatTimeShort(item.view.first, zone)}–{formatTimeShort(item.view.last, zone)}, {item.view.requests} pages
              </span>
            </>
          )}
          {status && <span className={`chip text-xs ${status[1]}`}>{status[0]}</span>}
          {item.message?.errorCode && <span className="text-xs">error {item.message.errorCode}</span>}
        </p>
        {item.message?.body && (
          <>
            <button onClick={() => setOpen((o) => !o)} className="mt-1 text-sm text-brand hover:underline">
              {open ? 'Hide message' : 'Show message'}
            </button>
            {open && (
              <div className="mt-2 space-y-2 text-sm">
                <p className="rounded-lg bg-paper px-3 py-2 text-ink-soft">{item.message.body}</p>
                {item.message.direction === 'in' && (
                  <p className="rounded-lg border border-line px-3 py-2 whitespace-pre-wrap text-ink-soft">
                    <span className="block text-xs text-muted">MediMind replied</span>
                    {item.message.reply || 'No reply sent.'}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </li>
  );
}

export default function Activity() {
  const { patientId, viewerZone } = usePatientScope();
  const [type, setType] = useState('all');
  const first = useApi(`/patients/${patientId}/activity`, { type });
  const [more, setMore] = useState({ type: null, items: [], nextBefore: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(null);

  const extra = more.type === type ? more : { items: [], nextBefore: null };
  const items = [...(first.data?.items || []), ...extra.items];
  const nextBefore = extra.items.length ? extra.nextBefore : first.data?.nextBefore;

  const loadMore = async () => {
    setLoadingMore(true);
    setMoreError(null);
    try {
      const { data } = await api.get(`/patients/${patientId}/activity`, { params: { type, before: nextBefore } });
      setMore({ type, items: [...extra.items, ...data.items], nextBefore: data.nextBefore });
    } catch (err) {
      setMoreError(errorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const days = [];
  for (const item of items) {
    const key = dayKey(item.at, viewerZone);
    if (!days.length || days[days.length - 1].key !== key) days.push({ key, label: dayLabel(item.at, viewerZone), items: [] });
    days[days.length - 1].items.push(item);
  }

  return (
    <div className="stagger space-y-5">
      <PageHeader title="Activity">
        Everything that happened with your record: changes and who made them, every text and call we sent, and when the people you share with viewed
        your information.
      </PageHeader>
      <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0" role="tablist" aria-label="Filter activity">
        <div className="flex w-max gap-1.5">
          {FILTERS.map(([v, label]) => (
            <button
              key={v}
              role="tab"
              aria-selected={type === v}
              onClick={() => setType(v)}
              className={`min-h-9 rounded-full border px-3.5 text-sm font-medium transition-colors ${
                type === v ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-card text-ink-soft hover:bg-paper'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <ErrorNote>{first.error}</ErrorNote>
      {first.loading && !first.data && <Loading />}
      {first.data && items.length === 0 && <EmptyState icon={History} title="Nothing here yet" />}
      {days.map((day) => (
        <section key={day.key} className="card px-4 sm:px-6">
          <h2 className="border-b border-line py-3 text-sm font-medium text-muted">{day.label}</h2>
          <ul className="divide-y divide-line">
            {day.items.map((item) => (
              <ActivityItem key={item.id} item={item} zone={viewerZone} />
            ))}
          </ul>
        </section>
      ))}
      <ErrorNote>{moreError}</ErrorNote>
      {nextBefore && (
        <div className="text-center">
          <button className="btn-secondary" disabled={loadingMore} onClick={loadMore}>
            {loadingMore ? 'Loading…' : 'Load older activity'}
          </button>
        </div>
      )}
    </div>
  );
}
