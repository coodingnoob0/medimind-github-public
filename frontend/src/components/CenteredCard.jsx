import { Link } from 'react-router-dom';
import { BellRing, HeartHandshake, LineChart, Pill } from 'lucide-react';

export function Logo({ className = 'size-8' }) {
  return (
    <span className={`grid shrink-0 place-items-center rounded-lg bg-brand text-white ${className}`}>
      <Pill className="size-[55%]" aria-hidden strokeWidth={2.25} />
    </span>
  );
}

export function Wordmark() {
  return (
    <span className="flex items-center gap-2.5">
      <Logo />
      <span className="text-lg font-semibold tracking-tight text-ink">MediMind</span>
    </span>
  );
}

const POINTS = [
  [BellRing, 'Reminders by text or call, at your local time'],
  [HeartHandshake, 'Caretakers alerted only when a dose is actually missed'],
  [LineChart, 'Adherence you and your care team can see at a glance'],
];

// Entry pages (login, signup, provider request). Brand panel on large
// screens, just the form on phones.
export default function CenteredCard({ children, below, wide }) {
  return (
    <div className="flex min-h-dvh bg-card lg:bg-paper">
      <aside className="relative hidden w-[44%] max-w-xl flex-col justify-between overflow-hidden bg-brand p-12 text-white lg:flex">
        <div aria-hidden className="pointer-events-none absolute -top-24 -right-24 size-96 rounded-full bg-white/5" />
        <div aria-hidden className="pointer-events-none absolute -bottom-32 -left-16 size-80 rounded-full bg-white/5" />
        <Link to="/login" className="relative flex items-center gap-2.5">
          <span className="grid size-9 place-items-center rounded-lg bg-white/15">
            <Pill className="size-5" aria-hidden />
          </span>
          <span className="text-xl font-semibold">MediMind</span>
        </Link>
        <div className="relative">
          <h2 className="max-w-sm text-3xl leading-tight font-semibold text-white">
            Medication reminders that reach the people who care.
          </h2>
          <ul className="mt-8 space-y-4">
            {POINTS.map(([Icon, text]) => (
              <li key={text} className="flex items-center gap-3 text-white/85">
                <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-white/10">
                  <Icon className="size-4.5" aria-hidden />
                </span>
                {text}
              </li>
            ))}
          </ul>
        </div>
      </aside>
      <main className="flex flex-1 flex-col items-center px-4 py-8 sm:justify-center sm:px-6">
        <Link to="/login" className="mb-8 self-start sm:self-center lg:hidden">
          <Wordmark />
        </Link>
        <div className={`stagger w-full ${wide ? 'max-w-xl' : 'max-w-md'} sm:card sm:p-8 lg:border-0 lg:bg-transparent lg:shadow-none`}>{children}</div>
        {below && <div className={`mt-8 w-full ${wide ? 'max-w-xl' : 'max-w-md'} text-center`}>{below}</div>}
      </main>
    </div>
  );
}
