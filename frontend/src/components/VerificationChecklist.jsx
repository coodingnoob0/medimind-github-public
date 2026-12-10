import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, Mail, Phone } from 'lucide-react';
import { api, errorMessage } from '../api/client.js';
import { useAuth, homePath } from '../context/AuthContext.jsx';
import ChannelVerification from './ChannelVerification.jsx';

// Neither item is skippable: "Continue" stays disabled until the account's
// email and a phone are both verified.
export default function VerificationChecklist({ next }) {
  const { user, contexts, refreshMe } = useAuth();
  const navigate = useNavigate();
  const email = user.channels.find((c) => c.kind === 'email' && c.value === user.email);
  const phone = user.channels.find((c) => c.kind === 'phone');
  const done = user.accountStatus === 'active';

  const items = [
    { key: 'email', title: 'Verify your email', icon: Mail, channel: email },
    { key: 'phone', title: 'Verify your phone', icon: Phone, channel: phone },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl">Two quick checks</h1>
        <p className="mt-1.5 text-ink-soft">We only send reminders and alerts to contact methods you've confirmed.</p>
      </div>
      <ol className="space-y-3">
        {items.map((item) => {
          const verified = item.channel?.verificationStatus === 'verified';
          return (
            <li key={item.key} className={`rounded-xl border p-4 transition-colors ${verified ? 'border-taken/30 bg-taken-soft/40' : 'border-line bg-card'}`}>
              <div className="mb-3 flex items-center gap-3">
                <span className={`grid size-8 place-items-center rounded-full ${verified ? 'bg-taken text-white' : 'bg-paper text-muted'}`}>
                  {verified ? <Check className="size-4" aria-hidden /> : <item.icon className="size-4" aria-hidden />}
                </span>
                <h2 className="text-base">{item.title}</h2>
              </div>
              {item.channel && (
                // Keyed by number, so switching numbers starts the code step afresh.
                <ChannelVerification key={item.channel.id} channel={item.channel} onVerified={() => refreshMe()} />
              )}
              {item.key === 'phone' && !verified && <ChangeNumber hasNumber={Boolean(item.channel)} onChanged={() => refreshMe()} />}
            </li>
          );
        })}
      </ol>
      <button className="btn-primary w-full" disabled={!done} onClick={() => navigate(next || homePath(contexts))}>
        Continue to dashboard
      </button>
      {!done && <p className="-mt-3 text-center text-sm text-muted">Both must be verified to continue.</p>}
    </div>
  );
}

// A mistyped number, or one already used by another account, can be
// replaced here before it's verified. The new number replaces the old one.
function ChangeNumber({ hasNumber, onChanged }) {
  const [open, setOpen] = useState(!hasNumber);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/me/channels', { kind: 'phone', value });
      setValue('');
      setOpen(false);
      await onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button type="button" className="mt-3 text-sm text-brand underline underline-offset-4" onClick={() => setOpen(true)}>
        Use a different number
      </button>
    );
  }
  return (
    <form onSubmit={save} className="mt-3 space-y-2 border-t border-line pt-3">
      <label htmlFor="new-phone" className="text-sm">
        {hasNumber ? 'New mobile number' : 'Mobile number'}
      </label>
      <input id="new-phone" type="tel" autoComplete="tel" placeholder="604-555-0123" value={value} onChange={(e) => setValue(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <button className="btn-secondary" disabled={busy || !value.trim()}>
          Use this number
        </button>
        {hasNumber && (
          <button type="button" className="btn-quiet" disabled={busy} onClick={() => setOpen(false)}>
            Cancel
          </button>
        )}
      </div>
      {error && <p className="text-sm text-missed">{error}</p>}
    </form>
  );
}
