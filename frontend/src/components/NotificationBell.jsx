import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlarmClock,
  AlertTriangle,
  Bell,
  CheckCheck,
  CircleAlert,
  HeartHandshake,
  Pill,
  ShieldAlert,
  UserCheck,
  X,
} from 'lucide-react';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { formatTimeShort, relativeTime } from '../utils/format.js';

const KIND = {
  dose_upcoming: { icon: AlarmClock, tone: 'bg-info-soft text-info' },
  dose_missed: { icon: CircleAlert, tone: 'bg-missed-soft text-missed' },
  dose_confirmed_late: { icon: CheckCheck, tone: 'bg-taken-soft text-taken' },
  delivery_failed: { icon: AlertTriangle, tone: 'bg-caution-soft text-caution' },
  refill_low: { icon: Pill, tone: 'bg-caution-soft text-caution' },
  link_request: { icon: HeartHandshake, tone: 'bg-brand-soft text-brand' },
  link_confirm: { icon: UserCheck, tone: 'bg-caution-soft text-caution' },
  link_accepted: { icon: HeartHandshake, tone: 'bg-taken-soft text-taken' },
  provider_alert: { icon: ShieldAlert, tone: 'bg-missed-soft text-missed' },
  alert_handled: { icon: UserCheck, tone: 'bg-taken-soft text-taken' },
};

// Times are rendered here, in the viewer's own timezone, so "due in 12
// min" is right whenever the panel is opened.
function describe(n, zone, now) {
  const at = n.data?.at;
  if (n.kind === 'dose_upcoming' && at) {
    const diff = new Date(at).getTime() - now;
    const when = diff > 60000 ? `due ${relativeTime(at, now)}` : diff > -60000 ? 'due now' : `was due at ${formatTimeShort(at, zone)}`;
    return { title: `${n.title} ${when}`, body: n.data.count > 1 ? `${n.data.count} medications at ${formatTimeShort(at, zone)}` : `Scheduled for ${formatTimeShort(at, zone)}` };
  }
  return { title: n.title, body: [n.body, at && `Dose scheduled ${formatTimeShort(at, zone)}`].filter(Boolean).join(' · ') };
}

export default function NotificationBell() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({ items: [], unread: 0 });
  const [now, setNow] = useState(() => Date.now());
  const ref = useRef(null);

  // A failed poll just keeps the last list.
  const load = useCallback(
    () =>
      api.get('/notifications').then(
        (res) => {
          setData(res.data);
          setNow(Date.now());
        },
        () => {},
      ),
    [],
  );

  useEffect(() => {
    api.get('/notifications').then((res) => setData(res.data), () => {});
    const poll = setInterval(load, 30000);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(poll);
      window.removeEventListener('focus', onFocus);
    };
  }, [load]);

  useEffect(() => {
    if (!open) return undefined;
    const tick = setInterval(() => setNow(Date.now()), 30000);
    const close = (e) => {
      if (e.type === 'keydown' ? e.key === 'Escape' : !ref.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      clearInterval(tick);
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const openItem = async (n) => {
    setOpen(false);
    if (!n.read) {
      setData((d) => ({ unread: Math.max(0, d.unread - 1), items: d.items.map((x) => (x.id === n.id ? { ...x, read: true } : x)) }));
      api.post(`/notifications/${n.id}/read`).catch(() => {});
    }
    if (n.link) navigate(n.link);
  };

  const readAll = async () => {
    setData((d) => ({ unread: 0, items: d.items.map((x) => ({ ...x, read: true })) }));
    await api.post('/notifications/read-all').catch(() => {});
  };

  // Cleared notifications are gone for good (the server keeps a record so
  // the same notice isn't created again).
  const clear = async (n) => {
    setData((d) => ({ unread: Math.max(0, d.unread - (n.read ? 0 : 1)), items: d.items.filter((x) => x.id !== n.id) }));
    await api.post(`/notifications/${n.id}/clear`).catch(() => load());
  };

  const clearAll = async () => {
    setData({ unread: 0, items: [] });
    await api.post('/notifications/clear-all').catch(() => load());
  };

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => {
          setOpen((o) => !o);
          if (!open) load();
        }}
        aria-expanded={open}
        aria-label={data.unread ? `Notifications, ${data.unread} unread` : 'Notifications'}
        className="relative rounded-lg p-2 text-ink-soft hover:bg-paper"
      >
        <Bell className="size-5" />
        {data.unread > 0 && (
          <span className="absolute top-1 right-1 grid min-w-4 place-items-center rounded-full bg-missed px-1 text-[0.6875rem] leading-4 font-medium text-white">
            {data.unread > 9 ? '9+' : data.unread}
          </span>
        )}
      </button>
      {open && (
        <div className="fixed inset-x-2 top-[4.25rem] z-40 overflow-hidden rounded-xl border border-line bg-card shadow-(--shadow-pop) sm:absolute sm:inset-x-auto sm:top-auto sm:right-0 sm:mt-2 sm:w-96">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <h2 className="text-base">Notifications</h2>
            <div className="flex items-center gap-4">
              {data.unread > 0 && (
                <button onClick={readAll} className="text-sm text-brand hover:underline">
                  Mark all read
                </button>
              )}
              {data.items.length > 0 && (
                <button onClick={clearAll} className="text-sm text-ink-soft hover:underline">
                  Clear all
                </button>
              )}
            </div>
          </div>
          {data.items.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-muted">You're all caught up.</p>
          ) : (
            <ul className="max-h-[min(70vh,28rem)] divide-y divide-line overflow-y-auto">
              {data.items.map((n) => {
                const k = KIND[n.kind] || KIND.link_request;
                const text = describe(n, user.timezone, now);
                return (
                  <li key={n.id} className={`flex items-start ${n.read ? '' : 'bg-brand-soft/40'}`}>
                    <button onClick={() => openItem(n)} className="flex min-w-0 flex-1 gap-3 py-3 pl-4 text-left hover:bg-paper">
                      <span className={`grid size-8 shrink-0 place-items-center rounded-full ${k.tone}`}>
                        <k.icon className="size-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={`block text-sm ${n.read ? 'text-ink-soft' : 'font-medium text-ink'}`}>{text.title}</span>
                        {text.body && <span className="mt-0.5 block text-sm text-muted">{text.body}</span>}
                        <span className="mt-1 block text-xs text-muted">{relativeTime(n.createdAt, now)}</span>
                      </span>
                      {!n.read && <span className="mt-2 size-2 shrink-0 rounded-full bg-brand" aria-label="Unread" />}
                    </button>
                    <button
                      onClick={() => clear(n)}
                      aria-label={`Clear notification: ${text.title}`}
                      title="Clear"
                      className="m-2 rounded-lg p-2 text-muted hover:bg-paper hover:text-ink"
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
