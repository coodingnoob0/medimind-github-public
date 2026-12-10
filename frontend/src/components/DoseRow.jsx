import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  BellRing,
  Check,
  Clock,
  MessageSquare,
  Minus,
  Pause,
  Phone,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { DoseBadge } from './badges.jsx';
import { formatTimeShort } from '../utils/format.js';

export const OPEN = ['scheduled', 'reminded', 'snoozed'];

const MSG_STATUS = {
  queued: 'sending…',
  sending: 'sending…',
  sent: 'sent',
  delivered: 'delivered',
  undelivered: 'not delivered',
  failed: 'not delivered',
  ringing: 'ringing…',
  'in-progress': 'in progress',
  completed: 'answered',
  'no-answer': 'not answered',
  busy: 'line busy',
  canceled: 'cancelled',
};
const BAD = new Set(['undelivered', 'failed', 'canceled']);
const TIER = (tier) => (tier === 'reminder_2' ? 'Follow-up ' : tier.startsWith('snooze') ? 'After snooze, ' : '');
const VIA = { sms: 'by text reply', voice: 'by phone', web: 'in the app' };
const FAILURE = {
  no_channel: 'No verified phone is set to receive reminders',
  send_failed: 'The text and call could not be delivered',
  not_sent: 'A system delay stopped the reminder going out',
};

// What happened to this dose so far, as short lines with icons.
export function doseStatusLines(dose, zone, viewerId) {
  const t = (d) => formatTimeShort(d, zone);
  const who = (p) => (p && p.id !== viewerId ? ` by ${p.name}` : '');
  const lines = dose.reminders.map((r) => ({
    icon: r.channel === 'voice' ? Phone : MessageSquare,
    text: `${TIER(r.tier)}${r.channel === 'voice' ? 'call' : 'text'} ${t(r.sentAt)} · ${MSG_STATUS[r.status] || r.status}`.replace(/^./, (c) => c.toUpperCase()),
    tone: BAD.has(r.status) ? 'text-missed' : '',
  }));
  const reminderAt = dose.reminderAt || dose.scheduledTime;
  // Doses close together share one reminder, which can come before this
  // dose's own time.
  const shared = new Date(reminderAt).getTime() !== new Date(dose.scheduledTime).getTime();
  const report = dose.patientReport === 'not_taken' ? [{ icon: Minus, text: 'Answered "not taken" by text or call' }] : [];
  switch (dose.state) {
    case 'scheduled':
      return [{ icon: BellRing, text: `Reminder goes out at ${t(reminderAt)}${shared ? ', with doses due around then' : ''}` }];
    case 'reminded':
      return [...lines, { icon: Clock, text: 'Waiting for confirmation' }];
    case 'snoozed':
      return [...lines, { icon: Pause, text: `Snoozed until ${t(dose.snoozedUntil)}` }];
    case 'confirmed':
      return [...lines, { icon: Check, tone: 'text-taken', text: `Taken ${t(dose.confirmedAt)}${dose.late ? ' (late)' : ''} ${VIA[dose.confirmationChannel] || ''}${who(dose.confirmedBy)}` }];
    case 'skipped':
      return [...lines, { icon: Minus, text: `Skipped ${t(dose.confirmedAt)}${who(dose.confirmedBy)}` }];
    case 'missed': {
      const e = dose.escalation || {};
      const esc =
        e.status === 'acknowledged'
          ? { icon: ShieldCheck, text: `Alert acknowledged${e.acknowledgedBy ? ` by ${e.acknowledgedBy.name}` : ''}` }
          : e.status === 'active'
            ? { icon: Users, text: `Caretakers being alerted (${e.notifiedCount} so far)` }
            : e.status === 'exhausted'
              ? { icon: Users, text: 'Caretakers alerted, no acknowledgement yet' }
              : e.status === 'resolved'
                ? null
                : { icon: Users, text: 'No caretaker to alert' };
      return [...lines, { icon: AlertTriangle, tone: 'text-missed', text: 'Not confirmed in time' }, ...report, ...(esc ? [esc] : [])];
    }
    case 'delivery_failed':
      return [...lines, { icon: AlertTriangle, tone: 'text-caution', text: `${FAILURE[dose.deliveryFailureReason] || 'Reminder not delivered'}. Not counted against adherence.` }, ...report];
    default:
      return lines;
  }
}

export default function DoseRow({ dose, base, zone, viewerId, caps, relation, maxSnoozes, busy, onAction, now }) {
  const open = OPEN.includes(dose.state);
  const dueSoon = new Date(dose.scheduledTime).getTime() - now < 60 * 60 * 1000;
  const canTake = caps.confirmDoses && (['reminded', 'snoozed', 'missed', 'delivery_failed'].includes(dose.state) || (dose.state === 'scheduled' && dueSoon));
  const showSnooze = ['reminded', 'snoozed'].includes(dose.state);
  const snoozeReason =
    dose.state === 'snoozed' ? 'Already snoozed' : dose.snoozeCount >= maxSnoozes ? `Snoozed ${maxSnoozes} times already` : null;
  const needsAck = relation === 'caretaker' && dose.state === 'missed' && ['active', 'exhausted'].includes(dose.escalation?.status);

  return (
    <li className="rounded-lg border border-line p-3 sm:p-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <Link to={`${base}/medications/${dose.medication.id}`} className="font-medium hover:text-brand">
            {dose.medication.name}
          </Link>
          <p className="text-sm text-muted">
            {[dose.medication.strength, dose.urgency === 'critical' && 'Critical'].filter(Boolean).join(' · ') || ' '}
          </p>
        </div>
        <DoseBadge state={dose.state} late={dose.late} />
      </div>

      <ul className="mt-2 space-y-1">
        {doseStatusLines(dose, zone, viewerId).map((l, i) => (
          <li key={i} className={`flex items-start gap-2 text-sm ${l.tone || 'text-ink-soft'}`}>
            <l.icon className="mt-0.5 size-3.5 shrink-0 opacity-80" aria-hidden />
            <span>{l.text}</span>
          </li>
        ))}
      </ul>

      {(caps.confirmDoses && (open || canTake)) || needsAck ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3 max-sm:[&>button]:flex-1">
          {canTake && (
            <button className="btn-primary min-h-9 px-3 text-sm" disabled={busy} onClick={() => onAction(dose, 'confirm')}>
              <Check className="size-4" aria-hidden />
              {dose.state === 'missed' ? 'Taken (late)' : 'Taken'}
            </button>
          )}
          {caps.confirmDoses && showSnooze && (
            <button
              className="btn-secondary min-h-9 px-3 text-sm"
              disabled={busy || Boolean(snoozeReason)}
              title={snoozeReason || undefined}
              onClick={() => onAction(dose, 'snooze')}
            >
              <Pause className="size-4" aria-hidden /> Snooze
            </button>
          )}
          {caps.confirmDoses && open && (
            <button className="btn-quiet min-h-9 text-sm" disabled={busy} onClick={() => onAction(dose, 'skip')}>
              Skip
            </button>
          )}
          {needsAck && (
            <button className="btn-secondary min-h-9 px-3 text-sm" disabled={busy} onClick={() => onAction(dose, 'acknowledge')}>
              <ShieldCheck className="size-4" aria-hidden /> Acknowledge alert
            </button>
          )}
          {caps.confirmDoses && showSnooze && snoozeReason && <span className="w-full text-xs text-muted sm:w-auto">{snoozeReason}</span>}
        </div>
      ) : null}
    </li>
  );
}
