import { useState } from 'react';
import { api, errorMessage } from '../api/client.js';
import { VerifiedPill } from './badges.jsx';

// The reusable verification unit: value, status, and while unverified a
// "Send code" button that turns into a code field. `basePath` is
// /me/channels or /patients/:id/channels.
// codeSent: a code was already sent (e.g. when starting a change of number),
// so open straight on the code field.
export default function ChannelVerification({ channel, basePath = '/me/channels', onVerified, codeSent = false }) {
  const [stage, setStage] = useState(codeSent ? 'sent' : 'idle'); // idle | sent
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const send = async (via) => {
    setBusy(true);
    setError(null);
    try {
      await api.post(`${basePath}/${channel.id}/send-code`, { via });
      setStage('sent');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const check = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { data } = await api.post(`${basePath}/${channel.id}/check-code`, { code });
      onVerified?.(data);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="min-w-0 font-medium break-all">{channel.value}</span>
        <VerifiedPill status={channel.verificationStatus} />
      </div>
      {channel.verificationStatus !== 'verified' &&
        (stage === 'idle' ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-secondary min-h-9 text-sm" disabled={busy} onClick={() => send('sms')}>
              {channel.kind === 'email' ? 'Send code' : 'Text me a code'}
            </button>
            {channel.kind === 'phone' && (
              <button type="button" className="btn-quiet min-h-9 text-sm" disabled={busy} onClick={() => send('call')}>
                Call me instead
              </button>
            )}
          </div>
        ) : (
          <form onSubmit={check} className="flex flex-wrap items-center gap-2">
            <input
              aria-label={`Code sent to ${channel.value}`}
              inputMode="numeric"
              autoComplete="one-time-code"
              className="w-36! text-center font-mono tracking-[0.3em]"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
              placeholder="000000"
              autoFocus
            />
            <button className="btn-primary" disabled={busy || code.length < 4}>
              Verify
            </button>
            <button type="button" className="btn-quiet" disabled={busy} onClick={() => send('sms')}>
              Resend
            </button>
          </form>
        ))}
      {error && <p className="text-sm text-missed">{error}</p>}
    </div>
  );
}
