import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, HeartHandshake, Pill } from 'lucide-react';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useApi, useAction } from '../hooks/useApi.js';
import { ErrorNote, PageHeader } from '../components/ui.jsx';
import { IncomingInvites } from './caretaker.jsx';

// Nobody picks a role at signup. This page offers the two ways to use
// MediMind; choosing one shows its section in the sidebar right away and
// takes the first step. Doing both is fine, now or later.
function Choice({ icon: Icon, title, text, active, activeLink, activeLabel, cta, onChoose, busy }) {
  return (
    <div className="card flex flex-col p-5 sm:p-6">
      <span className="grid size-12 place-items-center rounded-xl bg-brand-soft text-brand">
        <Icon className="size-6" aria-hidden />
      </span>
      <h2 className="mt-4 text-lg">{title}</h2>
      <p className="mt-1 flex-1 text-ink-soft">{text}</p>
      {active ? (
        <Link to={activeLink} className="btn-secondary mt-5 self-start">
          {activeLabel} <ArrowRight className="size-4" aria-hidden />
        </Link>
      ) : (
        <button className="btn-primary mt-5 self-start" disabled={busy} onClick={onChoose}>
          {cta} <ArrowRight className="size-4" aria-hidden />
        </button>
      )}
    </div>
  );
}

export default function GetStarted() {
  const { user, contexts, pending, refreshMe } = useAuth();
  const navigate = useNavigate();
  const requests = useApi('/caretaking/requests');
  const action = useAction();
  const has = (t) => contexts.some((c) => c.type === t);
  const asked = (pending?.caretakerRequests || 0) + (pending?.providerRequests || 0);

  // Records what the person wants so the right section appears, then goes
  // to the first step.
  const choose = (accountType, to) =>
    action.run(async () => {
      await api.patch('/me', { accountTypes: [accountType] });
      await refreshMe();
      navigate(to);
    });

  return (
    <div className="stagger mx-auto max-w-3xl space-y-6">
      <PageHeader eyebrow={`Welcome, ${user.firstName}`} title="How would you like to use MediMind?">
        Pick either one to begin. You can do both, now or any time later.
      </PageHeader>

      <IncomingInvites
        incoming={requests.data?.incoming}
        onDone={async () => {
          await Promise.all([requests.reload(), refreshMe()]);
        }}
      />
      {asked > 0 && (
        <p className="rounded-xl border border-info/20 bg-info-soft px-4 py-3 text-info">
          {pending.caretakerRequests > 0 && (
            <>
              Someone asked to be your caretaker.{' '}
              <Link to="/me/caretakers" className="font-medium underline underline-offset-4">
                Review
              </Link>{' '}
            </>
          )}
          {pending.providerRequests > 0 && (
            <>
              A care provider asked to link with you.{' '}
              <Link to="/me/providers" className="font-medium underline underline-offset-4">
                Review
              </Link>
            </>
          )}
        </p>
      )}
      <ErrorNote>{action.error}</ErrorNote>

      <div className="grid gap-4 sm:grid-cols-2">
        <Choice
          icon={Pill}
          title="Track my medications"
          text="Get reminders by text or phone call at the right time, confirm doses with one reply, and see how you're doing over time."
          cta="Add my first medication"
          active={has('patient')}
          activeLink="/me/dashboard"
          activeLabel="Go to my dashboard"
          busy={action.busy}
          onChoose={() => choose('patient', '/me/medications/new')}
        />
        <Choice
          icon={HeartHandshake}
          title="Help someone I care for"
          text="Be alerted if they miss a dose and see their schedule. They invite you, or you send them a request; nothing is shared until they agree."
          cta="Connect with someone"
          active={has('caretaker')}
          activeLink="/caretaking"
          activeLabel="Go to people you care for"
          busy={action.busy}
          onChoose={() => choose('caretaker', '/caretaking')}
        />
      </div>
      <p className="text-center text-sm text-muted">
        Are you a care provider?{' '}
        <Link to="/provider-access" className="underline underline-offset-4">
          Request care provider access
        </Link>
      </p>
    </div>
  );
}
