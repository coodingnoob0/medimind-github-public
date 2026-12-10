import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { api, errorMessage } from '../api/client.js';
import { useAuth, homePath } from '../context/AuthContext.jsx';
import CenteredCard from '../components/CenteredCard.jsx';
import VerificationChecklist from '../components/VerificationChecklist.jsx';
import MfaChallenge from '../components/MfaChallenge.jsx';
import { ErrorNote, Field, Loading } from '../components/ui.jsx';
import { useApi } from '../hooks/useApi.js';
import { browserZone, CANADIAN_ZONES } from '../utils/format.js';

function TimezoneSelect({ register, name = 'timezone' }) {
  const zones = [...new Set([browserZone(), ...CANADIAN_ZONES])];
  return (
    <select id={name} {...register(name, { required: true })}>
      {zones.map((z) => (
        <option key={z} value={z}>
          {z.replace('America/', '').replace('_', ' ')}
        </option>
      ))}
    </select>
  );
}

function NameFields({ register }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="First name" htmlFor="firstName">
        <input id="firstName" autoComplete="given-name" {...register('firstName', { required: true })} />
      </Field>
      <Field label="Last name" htmlFor="lastName">
        <input id="lastName" autoComplete="family-name" {...register('lastName', { required: true })} />
      </Field>
    </div>
  );
}

export function LoginPage() {
  const { login, user, contexts } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState(null);
  const [challenge, setChallenge] = useState(null);
  const { register, handleSubmit, formState } = useForm();
  const next = params.get('next');

  const goOn = (me) => {
    if (me.user.accountStatus !== 'active') navigate(`/verify${next ? `?next=${encodeURIComponent(next)}` : ''}`);
    else navigate(next || homePath(me.contexts));
  };

  if (challenge) {
    return (
      <CenteredCard>
        <MfaChallenge challenge={challenge} onDone={goOn} />
      </CenteredCard>
    );
  }
  if (user) return <Navigate to={user.accountStatus === 'active' ? next || homePath(contexts) : '/verify'} replace />;

  const onSubmit = async ({ email, password }) => {
    setError(null);
    try {
      const result = await login(email, password);
      if (result.mfa) setChallenge(result.mfa);
      else goOn(result);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const nextQuery = next ? `?next=${encodeURIComponent(next)}` : '';
  return (
    <CenteredCard
      below={
        <div className="space-y-3">
          <p>
            <Link to={`/signup${nextQuery}`} className="font-medium text-brand hover:underline underline-offset-4">
              New to MediMind? Create an account
            </Link>
          </p>
          <p className="border-t border-line pt-4 text-sm text-muted">
            <Link to="/provider-access" className="underline underline-offset-4">
              Are you a care provider? Request access.
            </Link>
          </p>
        </div>
      }
    >
      <h1 className="text-2xl">Welcome back</h1>
      <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4">
        <Field label="Email" htmlFor="email">
          <input id="email" type="email" autoComplete="email" {...register('email', { required: true })} />
        </Field>
        <Field label="Password" htmlFor="password">
          <input id="password" type="password" autoComplete="current-password" {...register('password', { required: true })} />
        </Field>
        <p className="-mt-2 text-right text-sm">
          <Link to="/forgot-password" className="text-brand underline-offset-4 hover:underline">
            Forgot password?
          </Link>
        </p>
        <ErrorNote>{error}</ErrorNote>
        <button className="btn-primary w-full" disabled={formState.isSubmitting}>
          Log in
        </button>
      </form>
    </CenteredCard>
  );
}

// Asks for a reset link by email. The answer is the same whether or not an
// account exists for that address.
export function ForgotPasswordPage() {
  const [sentTo, setSentTo] = useState(null);
  const [error, setError] = useState(null);
  const { register, handleSubmit, formState } = useForm();

  const onSubmit = async ({ email }) => {
    setError(null);
    try {
      await api.post('/auth/forgot-password', { email });
      setSentTo(email);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <CenteredCard
      below={
        <Link to="/login" className="underline underline-offset-4">
          Back to log in
        </Link>
      }
    >
      <h1 className="text-2xl">Reset your password</h1>
      {sentTo ? (
        <div className="mt-4 space-y-3 text-ink-soft">
          <p>
            If there's a MediMind account for <span className="font-medium text-ink">{sentTo}</span>, we've emailed it a link to set a
            new password. The link works once, for 1 hour.
          </p>
          <p className="text-sm text-muted">Nothing arrived? Check your spam folder, or ask again in a few minutes.</p>
        </div>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4">
          <p className="text-ink-soft">Enter the email you log in with and we'll send you a link to set a new password.</p>
          <Field label="Email" htmlFor="email">
            <input id="email" type="email" autoComplete="email" {...register('email', { required: true })} />
          </Field>
          <ErrorNote>{error}</ErrorNote>
          <button className="btn-primary w-full" disabled={formState.isSubmitting}>
            Email me a reset link
          </button>
        </form>
      )}
    </CenteredCard>
  );
}

// From the emailed link: set a new password. Signs in afterwards; every
// other session is signed out.
export function ResetPasswordPage() {
  const { token } = useParams();
  const { startSession } = useAuth();
  const navigate = useNavigate();
  const { data, error: loadError, loading } = useApi(`/auth/reset-password/${token}`);
  const [error, setError] = useState(null);
  const [challenge, setChallenge] = useState(null);
  const { register, handleSubmit, formState } = useForm();
  const goOn = (me) => navigate(me?.user?.accountStatus === 'active' ? homePath(me.contexts) : '/verify', { replace: true });

  const onSubmit = async ({ password }) => {
    setError(null);
    try {
      const res = await api.post(`/auth/reset-password/${token}`, { password });
      // Two-step login on: the password is changed; the second step signs in.
      if (res.data.mfaRequired) setChallenge(res.data);
      else goOn(await startSession(res.data));
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (challenge) {
    return (
      <CenteredCard>
        <p className="mb-4 rounded-lg bg-taken-soft px-3 py-2 text-sm text-taken">Your new password is saved.</p>
        <MfaChallenge challenge={challenge} onDone={goOn} />
      </CenteredCard>
    );
  }

  return (
    <CenteredCard
      below={
        <Link to="/login" className="underline underline-offset-4">
          Back to log in
        </Link>
      }
    >
      <h1 className="text-2xl">Set a new password</h1>
      {loading && <Loading />}
      {loadError && (
        <div className="mt-4 space-y-3">
          <ErrorNote>{loadError}</ErrorNote>
          <Link to="/forgot-password" className="btn-secondary w-full">
            Ask for a new link
          </Link>
        </div>
      )}
      {data && (
        <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4">
          <p className="text-ink-soft">For {data.email}. You'll be signed out on every other device.</p>
          <Field label="New password" htmlFor="password" hint="At least 10 characters.">
            <input id="password" type="password" autoComplete="new-password" {...register('password', { required: true, minLength: 10 })} />
          </Field>
          <Field label="Type it again" htmlFor="confirm" error={formState.errors.confirm && "The two passwords don't match"}>
            <input
              id="confirm"
              type="password"
              autoComplete="new-password"
              {...register('confirm', { required: true, validate: (v, values) => v === values.password })}
            />
          </Field>
          <ErrorNote>{error}</ErrorNote>
          <button className="btn-primary w-full" disabled={formState.isSubmitting}>
            Save new password
          </button>
        </form>
      )}
    </CenteredCard>
  );
}

// One signup for everyone except care providers. Nobody picks a role: after
// verification a new account lands on Get started.
export function SignupPage() {
  const { signup, user } = useAuth();
  const [params] = useSearchParams();
  const [error, setError] = useState(null);
  const { register, handleSubmit, formState } = useForm({ defaultValues: { timezone: browserZone() } });
  const next = params.get('next');

  if (user) {
    return (
      <CenteredCard>
        <VerificationChecklist next={next} />
      </CenteredCard>
    );
  }

  const onSubmit = async (values) => {
    setError(null);
    try {
      await signup({ ...values, dateOfBirth: values.dateOfBirth || null });
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <CenteredCard
      below={
        <div className="space-y-3">
          <p>
            <Link to="/login" className="underline underline-offset-4">
              Already have an account? Log in
            </Link>
          </p>
          <p className="text-sm text-muted">
            <Link to="/provider-access" className="underline underline-offset-4">
              Are you a care provider? Request access.
            </Link>
          </p>
        </div>
      }
    >
      <h1 className="text-2xl">Create your account</h1>
      <p className="mt-2 text-ink-soft">One account for everything: track your own medications, help someone you care for, or both.</p>
      <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4">
        <NameFields register={register} />
        <Field label="Email" htmlFor="email">
          <input id="email" type="email" autoComplete="email" {...register('email', { required: true })} />
        </Field>
        <Field label="Date of birth" htmlFor="dateOfBirth" optional>
          <input id="dateOfBirth" type="date" min="1900-01-01" max={new Date().toISOString().slice(0, 10)} autoComplete="bday" {...register('dateOfBirth')} />
        </Field>
        <Field label="Mobile phone" htmlFor="phone" hint="Reminders and alerts are sent here by text or call.">
          <input id="phone" type="tel" autoComplete="tel" placeholder="604-555-0123" {...register('phone', { required: true })} />
        </Field>
        <Field label="Password" htmlFor="password" hint="At least 10 characters.">
          <input id="password" type="password" autoComplete="new-password" {...register('password', { required: true, minLength: 10 })} />
        </Field>
        <Field label="Your timezone" htmlFor="timezone">
          <TimezoneSelect register={register} />
        </Field>
        <ErrorNote>{error}</ErrorNote>
        <button className="btn-primary w-full" disabled={formState.isSubmitting}>
          Create account
        </button>
      </form>
    </CenteredCard>
  );
}

export function VerifyPage() {
  const { user, loading } = useAuth();
  const [params] = useSearchParams();
  if (loading) return <Loading />;
  if (!user) return <Navigate to="/login" replace />;
  return (
    <CenteredCard>
      <VerificationChecklist next={params.get('next')} />
    </CenteredCard>
  );
}

export function ProviderAccessRequestPage() {
  const [token, setToken] = useState(null);
  const [error, setError] = useState(null);
  const { register, handleSubmit, formState } = useForm();

  const onSubmit = async (values) => {
    setError(null);
    try {
      const { data } = await api.post('/provider-requests', values);
      setToken(data.statusToken);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (token) {
    return (
      <CenteredCard>
        <p className="text-sm text-brand">Request received</p>
        <h1 className="mt-1 text-2xl">Thank you</h1>
        <p className="mt-3 text-ink-soft">
          An administrator will review your request. No account exists yet; if it's approved you'll get an email to set one
          up. We've also emailed you a link to check the status.
        </p>
        <Link to={`/provider-access/status/${token}`} className="btn-secondary mt-6 w-full">
          Check request status
        </Link>
      </CenteredCard>
    );
  }

  return (
    <CenteredCard below={<Link to="/login" className="underline underline-offset-4">Back to log in</Link>}>
      <p className="text-sm text-brand">Care providers</p>
      <h1 className="mt-1 text-2xl">Request access</h1>
      <p className="mt-2 text-ink-soft">
        Care provider accounts are created only after review. Submitting this form doesn't create an account.
      </p>
      <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4">
        <NameFields register={register} />
        <Field label="Work email" htmlFor="email">
          <input id="email" type="email" {...register('email', { required: true })} />
        </Field>
        <Field label="Practice or organization" htmlFor="practice">
          <input id="practice" {...register('practice', { required: true })} />
        </Field>
        <Field label="Professional identifier (optional)" htmlFor="professionalId" hint="E.g. licence number. Reviewed by a person, not checked automatically.">
          <input id="professionalId" {...register('professionalId')} />
        </Field>
        <ErrorNote>{error}</ErrorNote>
        <button className="btn-primary w-full" disabled={formState.isSubmitting}>
          Submit request
        </button>
      </form>
    </CenteredCard>
  );
}

const REQUEST_STATUS = {
  pending: { label: 'Pending review', cls: 'bg-info-soft text-info' },
  approved: { label: 'Approved', cls: 'bg-taken-soft text-taken' },
  rejected: { label: 'Not approved', cls: 'bg-missed-soft text-missed' },
};

export function ProviderRequestStatusPage() {
  const { token } = useParams();
  const { data, error, loading } = useApi(`/provider-requests/status/${token}`);
  return (
    <CenteredCard>
      <p className="text-sm text-brand">Care provider access</p>
      <h1 className="mt-1 text-2xl">Request status</h1>
      {loading && <Loading />}
      <ErrorNote>{error}</ErrorNote>
      {data && (
        <div className="mt-5 space-y-3">
          <span className={`chip ${REQUEST_STATUS[data.status].cls}`}>
            {REQUEST_STATUS[data.status].label}
          </span>
          <p className="text-ink-soft">
            {data.name}, {data.practice}
          </p>
          {data.status === 'approved' && <p>Check your email for the link to set up your account.</p>}
          {data.status === 'rejected' && data.rejectionReason && (
            <p className="rounded-lg bg-paper p-3">
              <span className="font-medium">Reason: </span>
              {data.rejectionReason}
            </p>
          )}
        </div>
      )}
    </CenteredCard>
  );
}

export function ProviderSetupPage() {
  const { token } = useParams();
  const { startSession, user } = useAuth();
  const { data, error: loadError, loading } = useApi(user ? null : `/auth/provider-setup/${token}`);
  const [error, setError] = useState(null);
  const { register, handleSubmit, formState } = useForm({ defaultValues: { timezone: browserZone() } });

  if (user) {
    return (
      <CenteredCard>
        <VerificationChecklist next="/provider" />
      </CenteredCard>
    );
  }

  const onSubmit = async (values) => {
    setError(null);
    try {
      const res = await api.post(`/auth/provider-setup/${token}`, values);
      await startSession(res.data);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <CenteredCard>
      <p className="text-sm text-brand">Care provider account</p>
      <h1 className="mt-1 text-2xl">Set up your account</h1>
      {loading && <Loading />}
      <ErrorNote>{loadError}</ErrorNote>
      {data && (
        <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4">
          <p className="text-ink-soft">
            {data.name} · {data.email}
          </p>
          <Field label="Password" htmlFor="password" hint="At least 10 characters.">
            <input id="password" type="password" autoComplete="new-password" {...register('password', { required: true, minLength: 10 })} />
          </Field>
          <Field label="Mobile phone" htmlFor="phone" hint="For alerts you choose to receive by text or call.">
            <input id="phone" type="tel" {...register('phone', { required: true })} />
          </Field>
          <Field label="Your timezone" htmlFor="timezone">
            <TimezoneSelect register={register} />
          </Field>
          <ErrorNote>{error}</ErrorNote>
          <button className="btn-primary w-full" disabled={formState.isSubmitting}>
            Continue
          </button>
        </form>
      )}
    </CenteredCard>
  );
}

// Link from an invite email/SMS. Signup is folded in: no account -> sign up
// (or log in) and come back here to accept.
export function InvitePage() {
  const { kind, token } = useParams();
  const { user, contexts, refreshMe } = useAuth();
  const navigate = useNavigate();
  const { data, error, loading } = useApi(`/invites/${kind}/${token}`);
  const [busy, setBusy] = useState(false);
  const [acceptError, setAcceptError] = useState(null);
  const [waiting, setWaiting] = useState(false);
  const here = `/invite/${kind}/${token}`;

  const respond = async () => {
    setBusy(true);
    setAcceptError(null);
    try {
      const res = await api.post(`/invites/${kind}/${token}/accept`);
      const me = await refreshMe();
      if (res.data.awaitingConfirmation) setWaiting(true);
      else navigate(kind === 'caretaker' ? '/caretaking' : '/me/providers', { state: { contexts: me.contexts } });
    } catch (err) {
      setAcceptError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <CenteredCard>
      <p className="text-sm text-brand">Invitation</p>
      {loading && <Loading />}
      <ErrorNote>{error}</ErrorNote>
      {waiting && (
        <>
          <h1 className="mt-1 text-2xl">Almost there</h1>
          <p className="mt-3 text-ink-soft">
            This invite went to {data?.sentTo || 'a different contact'}, which isn't on your account, so {data?.inviterName || 'they'} will confirm
            it's you. We've let them know. Nothing is shared until they do.
          </p>
          <Link to={homePath(contexts)} className="btn-primary mt-6 w-full">
            Go to my dashboard
          </Link>
        </>
      )}
      {data && !waiting && (
        <>
          <h1 className="mt-1 text-2xl">
            {kind === 'caretaker'
              ? `${data.inviterName} invited you to be their caretaker`
              : `${data.inviterName} wants to link with your account`}
          </h1>
          <p className="mt-3 text-ink-soft">
            {kind === 'caretaker'
              ? "You'll be able to see their medication schedule and be alerted if they miss a dose. They choose what access you get."
              : `${data.practice ? `${data.inviterName} (${data.practice})` : data.inviterName} will be able to view your medications and adherence and manage medications they prescribe. You can unlink at any time.`}
          </p>
          {user && user.accountStatus === 'active' ? (
            <div className="mt-6 space-y-3">
              <button className="btn-primary w-full" disabled={busy} onClick={respond}>
                Accept
              </button>
              <p className="text-center text-sm text-muted">
                Accepting as {user.name} · <span className="font-mono">{user.profileId}</span>
              </p>
              <Link to={homePath(contexts)} className="btn-quiet w-full">
                Not now
              </Link>
              <ErrorNote>{acceptError}</ErrorNote>
            </div>
          ) : (
            <div className="mt-6 space-y-3">
              <Link to={`/signup?next=${encodeURIComponent(here)}`} className="btn-primary w-full">
                Create an account to accept
              </Link>
              <Link to={`/login?next=${encodeURIComponent(here)}`} className="btn-secondary w-full">
                I already have an account
              </Link>

            </div>
          )}
        </>
      )}
    </CenteredCard>
  );
}
