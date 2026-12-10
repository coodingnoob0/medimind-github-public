import { useState } from 'react';
import { Copy, KeyRound, Mail, MessageSquare, ShieldCheck, Smartphone } from 'lucide-react';
import { api, errorMessage } from '../api/client.js';
import { ErrorNote, Field } from './ui.jsx';

const METHODS = [
  { id: 'totp', label: 'Authenticator app', icon: Smartphone, detail: 'Google Authenticator, Microsoft Authenticator, 1Password and similar. Works without signal.' },
  { id: 'sms', label: 'Text message', icon: MessageSquare, detail: 'A code texted to your verified phone at each login.' },
  { id: 'email', label: 'Email', icon: Mail, detail: 'A code emailed to your verified email at each login.' },
];
const LABEL = Object.fromEntries(METHODS.map((m) => [m.id, m.label]));

function RecoveryCodes({ codes, onDone }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-soft">
        Save these recovery codes somewhere safe, like a password manager. If you can't get a code, each one logs you in once.{' '}
        <span className="font-medium">They won't be shown again.</span>
      </p>
      <ul className="grid grid-cols-2 gap-2 rounded-lg bg-paper p-3 font-mono text-sm sm:grid-cols-5">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex justify-end gap-2">
        <button
          type="button"
          className="btn-quiet"
          onClick={() => navigator.clipboard?.writeText(codes.join('\n')).then(() => setCopied(true), () => {})}
        >
          <Copy className="size-4" aria-hidden /> {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" className="btn-primary" onClick={onDone}>
          I've saved them
        </button>
      </div>
    </div>
  );
}

// Settings → Two-step login. Optional for everyone. Turning it on, off, or
// making new recovery codes asks for the password.
export default function TwoStepSettings({ user, onChanged }) {
  const current = user.mfa?.method || null;
  const phone = user.channels.find((c) => c.kind === 'phone' && c.verificationStatus === 'verified');
  const email = user.channels.find((c) => c.kind === 'email' && c.value === user.email && c.verificationStatus === 'verified');
  const available = { totp: true, sms: Boolean(phone), email: Boolean(email) };

  const [step, setStep] = useState(null); // null | 'choose' | 'confirm' | 'codes' | 'off' | 'regen'
  const [method, setMethod] = useState(null);
  const [setup, setSetup] = useState(null); // { qr, secret } or { sentTo }
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const reset = () => {
    setStep(null);
    setMethod(null);
    setSetup(null);
    setCode('');
    setPassword('');
    setError(null);
  };
  const call = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const choose = (id) =>
    call(async () => {
      setMethod(id);
      const { data } = id === 'totp' ? await api.post('/me/mfa/totp') : await api.post('/me/mfa/send-code', { method: id });
      setSetup(data);
      setStep('confirm');
    });

  if (step === 'codes' && codes) {
    return (
      <RecoveryCodes
        codes={codes}
        onDone={() => {
          setCodes(null);
          reset();
        }}
      />
    );
  }

  if (step === 'choose') {
    return (
      <div className="space-y-3">
        <p className="text-sm text-ink-soft">How do you want to prove it's you after your password?</p>
        {METHODS.map(({ id, label, icon: Icon, detail }) => (
          <button
            key={id}
            type="button"
            disabled={!available[id] || busy}
            onClick={() => choose(id)}
            className="flex w-full items-start gap-3 rounded-lg border border-line p-3 text-left hover:border-brand disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Icon className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden />
            <span>
              <span className="block font-medium">{label}</span>
              <span className="block text-sm text-muted">
                {available[id] ? detail : id === 'sms' ? 'Verify a phone number under Contact methods first.' : 'Verify your email under Contact methods first.'}
              </span>
            </span>
          </button>
        ))}
        <ErrorNote>{error}</ErrorNote>
        <div className="flex justify-end">
          <button type="button" className="btn-quiet" onClick={reset}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (step === 'confirm') {
    return (
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          call(async () => {
            const { data } = await api.post('/me/mfa/enable', { method, code, password });
            setCodes(data.recoveryCodes);
            setStep('codes');
            onChanged?.();
          });
        }}
      >
        {method === 'totp' ? (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <img src={setup.qr} alt="QR code to scan with your authenticator app" className="size-44 shrink-0 rounded-lg border border-line bg-white p-1" />
            <div className="min-w-0 space-y-2 text-sm text-ink-soft">
              <p>Scan this with your authenticator app, then type the 6-digit code it shows.</p>
              <p>
                Can't scan? Enter this key instead:
                <code className="mt-1 block break-all rounded bg-paper px-2 py-1 font-mono text-xs">{setup.secret.match(/.{1,4}/g).join(' ')}</code>
              </p>
            </div>
          </div>
        ) : (
          <p className="text-sm text-ink-soft">
            We {method === 'sms' ? 'texted' : 'emailed'} a code to {setup.sentTo}. Enter it to confirm this works.
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Code" htmlFor="mfa-setup-code">
            <input
              id="mfa-setup-code"
              autoComplete="one-time-code"
              inputMode="numeric"
              className="font-mono tracking-widest"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
          </Field>
          <Field label="Your password" htmlFor="mfa-setup-password">
            <input id="mfa-setup-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
        </div>
        <ErrorNote>{error}</ErrorNote>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-quiet" onClick={reset}>
            Cancel
          </button>
          <button className="btn-primary" disabled={busy || code.length !== 6 || !password}>
            Turn on
          </button>
        </div>
      </form>
    );
  }

  if (step === 'off' || step === 'regen') {
    return (
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          call(async () => {
            if (step === 'off') {
              await api.post('/me/mfa/disable', { password });
              reset();
              onChanged?.();
            } else {
              const { data } = await api.post('/me/mfa/recovery-codes', { password });
              setCodes(data.recoveryCodes);
              setStep('codes');
              onChanged?.();
            }
          });
        }}
      >
        <p className="text-sm text-ink-soft">
          {step === 'off' ? 'Logging in will only need your password again.' : 'Your old recovery codes stop working and you get 10 new ones.'}
        </p>
        <Field label="Your password" htmlFor="mfa-password">
          <input id="mfa-password" type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <ErrorNote>{error}</ErrorNote>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-quiet" onClick={reset}>
            Cancel
          </button>
          <button className={step === 'off' ? 'btn-danger' : 'btn-primary'} disabled={busy || !password}>
            {step === 'off' ? 'Turn off' : 'Make new codes'}
          </button>
        </div>
      </form>
    );
  }

  if (!current) {
    return (
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-ink-soft">Off. Logging in needs only your password.</p>
        <button type="button" className="btn-secondary" onClick={() => setStep('choose')}>
          <ShieldCheck className="size-4" aria-hidden /> Turn on
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="flex items-center gap-2 text-sm">
        <ShieldCheck className="size-5 text-taken" aria-hidden />
        <span>
          <span className="font-medium">On</span>, using {LABEL[current].toLowerCase()}.
        </span>
      </p>
      <p className="flex items-center gap-2 text-sm text-ink-soft">
        <KeyRound className="size-4" aria-hidden /> {user.mfa.recoveryCodesLeft} of 10 recovery codes left.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn-quiet" onClick={() => setStep('regen')}>
          New recovery codes
        </button>
        <button type="button" className="btn-secondary" onClick={() => setStep('off')}>
          Turn off
        </button>
      </div>
    </div>
  );
}
