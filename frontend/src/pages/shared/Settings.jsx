import { useState } from 'react';
import { Mail, Phone, Plus, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useAction } from '../../hooks/useApi.js';
import ChannelVerification from '../../components/ChannelVerification.jsx';
import ProfileId from '../../components/ProfileId.jsx';
import TwoStepSettings from '../../components/TwoStepSettings.jsx';
import { ErrorNote, Field, PageHeader, Segmented, Toggle } from '../../components/ui.jsx';
import { browserZone, CANADIAN_ZONES } from '../../utils/format.js';

// Settings rows: title + description on the left, controls on the right
// (stacked on phones).
function SettingsGroup({ title, description, children }) {
  return (
    <section className="grid gap-4 border-b border-line py-8 first:pt-0 last:border-0 lg:grid-cols-[16rem_1fr] lg:gap-10">
      <div>
        <h2 className="text-base">{title}</h2>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      <div className="card min-w-0 p-4 sm:p-6">{children}</div>
    </section>
  );
}

const today = () => new Date().toISOString().slice(0, 10);

function ProfileForm({ user, onSaved }) {
  const zones = [...new Set([user.timezone, browserZone(), ...CANADIAN_ZONES])];
  const initial = {
    firstName: user.firstName || '',
    lastName: user.lastName || '',
    dateOfBirth: user.dateOfBirth || '',
    timezone: user.timezone,
  };
  const [form, setForm] = useState(initial);
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const set = (patch) => {
    setSaved(false);
    setForm((f) => ({ ...f, ...patch }));
  };

  const save = (e) => {
    e.preventDefault();
    action.run(async () => {
      await api.patch('/me', { ...form, dateOfBirth: form.dateOfBirth || null });
      await onSaved();
      setSaved(true);
    });
  };

  return (
    <form onSubmit={save} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-paper px-4 py-3">
        <div>
          <p className="text-sm text-muted">Profile ID</p>
          <ProfileId value={user.profileId} />
        </div>
        <p className="max-w-60 text-sm text-muted">Your unique MediMind identifier. It never changes.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="First name" htmlFor="firstName">
          <input id="firstName" autoComplete="given-name" value={form.firstName} onChange={(e) => set({ firstName: e.target.value })} required />
        </Field>
        <Field label="Last name" htmlFor="lastName">
          <input id="lastName" autoComplete="family-name" value={form.lastName} onChange={(e) => set({ lastName: e.target.value })} required />
        </Field>
        <Field label="Date of birth" htmlFor="dob" optional>
          <input id="dob" type="date" max={today()} min="1900-01-01" autoComplete="bday" value={form.dateOfBirth} onChange={(e) => set({ dateOfBirth: e.target.value })} />
        </Field>
        <Field label="Timezone" htmlFor="tz" hint="Every time you see is shown in this timezone.">
          <select id="tz" value={form.timezone} onChange={(e) => set({ timezone: e.target.value })}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z.replace('America/', '').replace('_', ' ')}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="truncate text-sm text-muted">{user.email}</p>
        <div className="flex items-center gap-3">
          {saved && !dirty && <span className="text-sm text-taken">Saved</span>}
          <button className="btn-primary" disabled={!dirty || action.busy || !form.firstName.trim() || !form.lastName.trim()}>
            Save
          </button>
        </div>
      </div>
      <ErrorNote>{action.error}</ErrorNote>
    </form>
  );
}

// Which switches a phone shows: reminders only for someone with their own
// medications, missed-dose alerts only for someone who cares for a patient
// (or a provider's own alerts).
function ChannelRow({ c, variant, save, busy, removable, pendingLabel, codeSent, takesMeds, getsAlerts }) {
  const unverified = c.verificationStatus !== 'verified';
  const Icon = c.kind === 'email' ? Mail : Phone;
  const patchChannel = (body) => save(() => api.patch(`/me/channels/${c.id}`, body));
  const alertWord = variant === 'provider' ? 'alerts you set up' : 'missed-dose alerts';
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg bg-paper text-muted">
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        {pendingLabel && <p className="mb-1 text-sm font-medium text-caution">{pendingLabel}</p>}
        <ChannelVerification channel={c} codeSent={codeSent} onVerified={() => save(async () => {})} />
        {c.kind === 'phone' && !unverified && variant !== 'admin' && (takesMeds || getsAlerts) && (
          <div className="mt-3 space-y-2">
            {takesMeds && (
              <>
                <Toggle label="Medication reminders" checked={c.useForReminders} disabled={busy} onChange={(v) => patchChannel({ useForReminders: v })} />
                {!c.useForReminders && (
                  <p className="rounded-lg bg-caution-soft px-3 py-2 text-sm text-caution">
                    Reminders are off for this number: you won't get any texts or calls for your doses. Turn this on to get them.
                  </p>
                )}
              </>
            )}
            {getsAlerts && (
              <>
                <Toggle label={`Text me ${alertWord}`} checked={c.useForEscalationSms} disabled={busy} onChange={(v) => patchChannel({ useForEscalationSms: v })} />
                <Toggle label={`Call me for ${alertWord}`} checked={c.useForEscalationVoice} disabled={busy} onChange={(v) => patchChannel({ useForEscalationVoice: v })} />
              </>
            )}
          </div>
        )}
      </div>
      {removable && (
        <button className="self-start rounded-lg p-2 text-muted hover:bg-missed-soft hover:text-missed" aria-label={`Remove ${c.value}`} onClick={() => save(() => api.delete(`/me/channels/${c.id}`))}>
          <Trash2 className="size-4" />
        </button>
      )}
    </div>
  );
}

// Everyone except care providers has exactly one phone. Changing it adds
// the new number as pending; once it's verified it replaces the old one
// (the server does the swap), so reminders never stop in between.
function ContactMethods({ user, variant, save, busy, takesMeds, getsAlerts }) {
  const [changing, setChanging] = useState(false);
  const [value, setValue] = useState('');
  const [kind, setKind] = useState(user.isProvider ? 'phone' : 'email');
  // The pending number a code was just texted to.
  const [sentTo, setSentTo] = useState(null);
  const phones = user.channels.filter((c) => c.kind === 'phone');
  const emails = user.channels.filter((c) => c.kind === 'email');
  const current = phones.find((c) => c.verificationStatus === 'verified');
  const pending = phones.filter((c) => c !== current);
  const verifiedCount = phones.filter((c) => c.verificationStatus === 'verified').length;
  const rowProps = { variant, save, busy, takesMeds, getsAlerts };

  const startChange = (e) => {
    e.preventDefault();
    save(async () => {
      const { data } = await api.post('/me/channels', { kind: 'phone', value });
      // Send the code straight away: the next step is always verifying it.
      await api.post(`/me/channels/${data.channelId}/send-code`, { via: 'sms' }).then(() => setSentTo(data.channelId), () => {});
      setValue('');
      setChanging(false);
    });
  };

  const addOther = (e) => {
    e.preventDefault();
    save(async () => {
      await api.post('/me/channels', { kind, value });
      setValue('');
    });
  };

  return (
    <div className="divide-y divide-line">
      {user.isProvider ? (
        phones.map((c) => (
          <div key={c.id} className="py-4 first:pt-0">
            <ChannelRow c={c} {...rowProps} removable={!(c.verificationStatus === 'verified' && verifiedCount === 1)} />
          </div>
        ))
      ) : (
        <div className="space-y-4 py-4 first:pt-0">
          {(current || pending[0]) && <ChannelRow c={current || pending[0]} {...rowProps} pendingLabel={current ? null : 'Verify your mobile number'} />}
          {current && pending[0] && (
            <div className="rounded-lg border border-caution/30 bg-caution-soft/40 p-3">
              <ChannelRow key={pending[0].id} c={pending[0]} {...rowProps} codeSent={sentTo === pending[0].id} pendingLabel="New number: enter the code we texted to finish changing" />
              <p className="mt-2 text-sm text-muted">{current.value} keeps receiving everything until the new number is verified.</p>
              <button className="btn-quiet mt-1 -ml-3 text-sm" disabled={busy} onClick={() => save(() => api.delete(`/me/channels/${pending[0].id}`))}>
                Cancel change
              </button>
            </div>
          )}
          {current && !pending[0] &&
            (changing ? (
              <form onSubmit={startChange} className="flex flex-col gap-2 sm:flex-row">
                <input aria-label="New mobile number" type="tel" autoFocus value={value} onChange={(e) => setValue(e.target.value)} placeholder="New mobile number" />
                <button className="btn-primary" disabled={!value.trim() || busy}>
                  Send code
                </button>
                <button type="button" className="btn-quiet" onClick={() => setChanging(false)}>
                  Cancel
                </button>
              </form>
            ) : (
              <button className="btn-secondary min-h-9 text-sm" onClick={() => setChanging(true)}>
                <Phone className="size-4" aria-hidden /> Change number
              </button>
            ))}
        </div>
      )}

      {emails.map((c) => (
        <div key={c.id} className="py-4">
          <ChannelRow c={c} {...rowProps} removable={c.value !== user.email} />
        </div>
      ))}

      <form className="flex flex-col gap-2 pt-4 sm:flex-row" onSubmit={addOther}>
        {user.isProvider ? (
          <select aria-label="Type" className="sm:w-32" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="phone">Phone</option>
            <option value="email">Email</option>
          </select>
        ) : null}
        <input
          aria-label={user.isProvider ? 'New contact' : 'Another email address'}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={kind === 'phone' && user.isProvider ? '604-555-0123' : 'Another email address'}
        />
        <button className="btn-secondary" disabled={!value.trim() || busy || changing}>
          <Plus className="size-4" aria-hidden /> Add {user.isProvider ? '' : 'email'}
        </button>
      </form>
    </div>
  );
}

// One settings page for every role; each person's own preferences.
// variant: patient | caretaker | provider | admin
export default function Settings({ variant = 'patient' }) {
  const { user, contexts, refreshMe } = useAuth();
  const takesMeds = variant === 'patient' || contexts.some((c) => c.type === 'patient');
  const getsAlerts = variant === 'provider' || contexts.some((c) => c.type === 'caretaker');
  const remindersOff = !user.channels.some((c) => c.kind === 'phone' && c.verificationStatus === 'verified' && c.useForReminders);
  const action = useAction();
  const [quiet, setQuiet] = useState({ start: user.quietHours?.start || '', end: user.quietHours?.end || '' });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [pwMsg, setPwMsg] = useState(null);

  const save = (fn) =>
    action.run(async () => {
      await fn();
      await refreshMe();
    });
  const patchMe = (body) => save(() => api.patch('/me', body));

  const title = variant === 'provider' || variant === 'admin' ? 'Account settings' : 'Settings';

  return (
    <div className="stagger">
      <PageHeader title={title} />
      <ErrorNote>{action.error}</ErrorNote>

      <SettingsGroup title="Profile" description="How you appear to the people you're linked with.">
        <ProfileForm user={user} onSaved={refreshMe} />
      </SettingsGroup>

      <SettingsGroup
        title="Contact methods"
        description={
          user.isProvider
            ? 'Only verified contact methods ever receive anything.'
            : 'One mobile number per account. Only verified contact methods ever receive anything.'
        }
      >
        <ContactMethods user={user} variant={variant} save={save} busy={action.busy} takesMeds={takesMeds} getsAlerts={getsAlerts} />
      </SettingsGroup>

      {variant === 'patient' && (
        <SettingsGroup title="Reminders" description="How reminders reach you, and what they say.">
          <div className="space-y-5">
            {remindersOff && (
              <p className="rounded-lg bg-caution-soft px-3 py-2 text-sm text-caution">
                Medication reminders are off for your phone (under Contact methods), so these choices aren't used until you turn them back on.
              </p>
            )}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-ink">First reminder</span>
              <Segmented label="First reminder" value={user.reminderPreferences?.first || 'sms'} onChange={(v) => patchMe({ reminderPreferences: { first: v } })} options={[['sms', 'Text'], ['voice', 'Call']]} />
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-ink">If I don't respond</span>
              <Segmented label="Follow-up reminder" value={user.reminderPreferences?.followUp || 'voice'} onChange={(v) => patchMe({ reminderPreferences: { followUp: v } })} options={[['sms', 'Text'], ['voice', 'Call']]} />
            </div>
            <p className="border-t border-line pt-4 text-sm text-muted">
              Texts and calls name each medication so you can answer for each one. Anyone who sees your phone can read them. To
              use a private name instead (for example &ldquo;heart pill&rdquo;), set a text label on the medication. Voicemail never
              names a medication.
            </p>
          </div>
        </SettingsGroup>
      )}

      <SettingsGroup
        title="Quiet hours"
        description={
          variant === 'patient'
            ? 'Refill reminders wait until quiet hours end. Doses you scheduled still remind you, and missed-dose alerts to caretakers always go out.'
            : variant === 'caretaker'
              ? "Non-urgent messages wait. A missed-dose alert still reaches you; that's the point of an alert."
              : 'Non-urgent messages wait until quiet hours end.'
        }
      >
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From" htmlFor="qstart">
            <input id="qstart" type="time" className="w-36" value={quiet.start} onChange={(e) => setQuiet({ ...quiet, start: e.target.value })} />
          </Field>
          <Field label="Until" htmlFor="qend">
            <input id="qend" type="time" className="w-36" value={quiet.end} onChange={(e) => setQuiet({ ...quiet, end: e.target.value })} />
          </Field>
          <button className="btn-secondary" disabled={action.busy} onClick={() => patchMe({ quietHours: quiet })}>
            Save
          </button>
          {(user.quietHours?.start || quiet.start) && (
            <button
              className="btn-quiet"
              onClick={() => {
                setQuiet({ start: '', end: '' });
                patchMe({ quietHours: { start: null, end: null } });
              }}
            >
              Clear
            </button>
          )}
        </div>
        <p className="mt-3 text-sm text-muted">In your own timezone.</p>
      </SettingsGroup>

      <SettingsGroup title="Password" description="Changing it signs you out everywhere else.">
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setPwMsg(null);
            try {
              await api.post('/auth/password', pw);
              setPw({ currentPassword: '', newPassword: '' });
              setPwMsg('Password changed.');
            } catch (err) {
              setPwMsg(errorMessage(err));
            }
          }}
        >
          <Field label="Current password" htmlFor="cur">
            <input id="cur" type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} />
          </Field>
          <Field label="New password" htmlFor="new" hint="At least 10 characters.">
            <input id="new" type="password" autoComplete="new-password" minLength={10} value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} />
          </Field>
          <div className="flex items-center justify-end gap-3 sm:col-span-2">
            {pwMsg && <span className="text-sm text-ink-soft">{pwMsg}</span>}
            <button className="btn-secondary" disabled={!pw.currentPassword || pw.newPassword.length < 10}>
              Change password
            </button>
          </div>
        </form>
      </SettingsGroup>

      <SettingsGroup title="Two-step login" description="Optional. After your password, you also enter a code from an app, a text or an email.">
        <TwoStepSettings user={user} onChanged={refreshMe} />
      </SettingsGroup>
    </div>
  );
}
