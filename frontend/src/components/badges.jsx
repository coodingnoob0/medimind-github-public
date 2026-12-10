import { AlertTriangle, Check, CircleAlert, Clock, Minus, Pause, ShieldCheck, Circle } from 'lucide-react';

// Status is always a word plus an icon, never colour alone.

const Chip = ({ icon: Icon, cls, children }) => (
  <span className={`chip ${cls}`}>
    <Icon className="size-3.5" aria-hidden strokeWidth={2.25} />
    {children}
  </span>
);

const DOSE = {
  scheduled: { label: 'Upcoming', icon: Clock, cls: 'bg-paper text-ink-soft ring-1 ring-line ring-inset' },
  reminded: { label: 'Due now', icon: Clock, cls: 'bg-info-soft text-info' },
  snoozed: { label: 'Snoozed', icon: Pause, cls: 'bg-info-soft text-info' },
  confirmed: { label: 'Taken', icon: Check, cls: 'bg-taken-soft text-taken' },
  skipped: { label: 'Skipped', icon: Minus, cls: 'bg-paper text-muted ring-1 ring-line ring-inset' },
  missed: { label: 'Missed', icon: CircleAlert, cls: 'bg-missed-soft text-missed' },
  delivery_failed: { label: 'Not delivered', icon: AlertTriangle, cls: 'bg-caution-soft text-caution' },
  cancelled: { label: 'Cancelled', icon: Minus, cls: 'bg-paper text-muted' },
};

export function DoseBadge({ state, late }) {
  const d = DOSE[state] || DOSE.scheduled;
  return (
    <Chip icon={d.icon} cls={d.cls}>
      {d.label}
      {late && state === 'confirmed' ? ' late' : ''}
    </Chip>
  );
}

const MED = {
  on_track: { label: 'On track', icon: Check, cls: 'bg-taken-soft text-taken' },
  missed_recently: { label: 'Missed recently', icon: CircleAlert, cls: 'bg-missed-soft text-missed' },
  prn: { label: 'As needed', icon: Circle, cls: 'bg-paper text-ink-soft ring-1 ring-line ring-inset' },
};

export function MedBadge({ badge }) {
  const d = MED[badge] || MED.on_track;
  return (
    <Chip icon={d.icon} cls={d.cls}>
      {d.label}
    </Chip>
  );
}

export function VerifiedPill({ status }) {
  return status === 'verified' ? (
    <Chip icon={ShieldCheck} cls="bg-taken-soft text-taken">
      Verified
    </Chip>
  ) : (
    <Chip icon={Circle} cls="bg-paper text-muted ring-1 ring-line ring-inset">
      Unverified
    </Chip>
  );
}

const PATIENT_STATUS = {
  unacknowledged_issue: { label: 'Needs attention', icon: CircleAlert, cls: 'bg-missed-soft text-missed' },
  recent_missed: { label: 'Recent miss', icon: Clock, cls: 'bg-caution-soft text-caution' },
  on_track: { label: 'On track', icon: Check, cls: 'bg-taken-soft text-taken' },
};

export function PatientStatusBadge({ status }) {
  const d = PATIENT_STATUS[status] || PATIENT_STATUS.on_track;
  return (
    <Chip icon={d.icon} cls={d.cls}>
      {d.label}
    </Chip>
  );
}
