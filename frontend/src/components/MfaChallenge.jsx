import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { api, errorMessage } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { ErrorNote, Field } from './ui.jsx';

const PROMPT = {
  totp: 'Enter the 6-digit code from your authenticator app.',
  sms: (to) => `We texted a code to ${to}.`,
  email: (to) => `We emailed a code to ${to}.`,
};

// The second step of a two-step login, after the password (or a password
// reset). challenge: { mfaToken, method, sentTo } from the server.
export default function MfaChallenge({ challenge, onDone }) {
  const { startSession } = useAuth();
  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  const prompt = typeof PROMPT[challenge.method] === 'function' ? PROMPT[challenge.method](challenge.sentTo) : PROMPT[challenge.method];

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { mfaToken: challenge.mfaToken, ...(useRecovery ? { recoveryCode: code } : { code }) };
      const res = await api.post('/auth/mfa', body);
      onDone(await startSession(res.data));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const resend = async () => {
    setError(null);
    try {
      await api.post('/auth/mfa/resend', { mfaToken: challenge.mfaToken });
      setNotice('A new code is on its way.');
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div>
      <span className="grid size-10 place-items-center rounded-full bg-brand-soft text-brand">
        <ShieldCheck className="size-5" aria-hidden />
      </span>
      <h1 className="mt-3 text-2xl">Two-step login</h1>
      <p className="mt-2 text-ink-soft">{useRecovery ? 'Enter one of the recovery codes you saved when you turned this on. Each works once.' : prompt}</p>
      <form onSubmit={submit} className="mt-6 space-y-4">
        <Field label={useRecovery ? 'Recovery code' : 'Code'} htmlFor="mfa-code">
          <input
            id="mfa-code"
            autoFocus
            autoComplete="one-time-code"
            inputMode={useRecovery ? 'text' : 'numeric'}
            className="font-mono tracking-widest"
            placeholder={useRecovery ? 'xxxxx-xxxxx' : '123456'}
            value={code}
            onChange={(e) => setCode(useRecovery ? e.target.value.slice(0, 20) : e.target.value.replace(/\D/g, '').slice(0, 6))}
          />
        </Field>
        <ErrorNote>{error}</ErrorNote>
        {notice && <p className="text-sm text-taken">{notice}</p>}
        <button className="btn-primary w-full" disabled={busy || code.trim().length < 6}>
          Continue
        </button>
      </form>
      <div className="mt-4 flex flex-wrap justify-between gap-2 text-sm">
        {['sms', 'email'].includes(challenge.method) && !useRecovery ? (
          <button type="button" className="text-brand underline-offset-4 hover:underline" onClick={resend}>
            Send a new code
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          className="text-brand underline-offset-4 hover:underline"
          onClick={() => {
            setUseRecovery((v) => !v);
            setCode('');
            setError(null);
          }}
        >
          {useRecovery ? 'Use a code instead' : 'Use a recovery code'}
        </button>
      </div>
      <p className="mt-4 text-xs text-muted">Lost your phone and your recovery codes? Ask a MediMind admin to turn two-step login off for you.</p>
    </div>
  );
}
