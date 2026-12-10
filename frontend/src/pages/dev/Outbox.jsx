import { useEffect, useState } from 'react';
import { api } from '../../api/client.js';
import { useApi, useAction } from '../../hooks/useApi.js';
import { ErrorNote, PageHeader, Section } from '../../components/ui.jsx';

// Dev, and production while test tools are on (ENABLE_TEST_TOOLS). What the console driver "sent", and controls to act as the
// recipient's phone: reply to a text, answer a call and press keys, or make
// a delivery fail.
const KEYS = { dose_confirm: ['1', '2', '3', '9'], escalation_ack: ['1'], alert_ack: ['1'] };
export default function DevOutbox() {
  const { data, error, reload } = useApi('/dev/outbox');
  const [reply, setReply] = useState({ from: '', body: '1' });
  const [result, setResult] = useState(null);
  const action = useAction();

  useEffect(() => {
    const t = setInterval(reload, 4000);
    return () => clearInterval(t);
  }, [reload]);

  // Replies and call prompts are shown as the phone would show or say them.
  const run = (fn, label) =>
    action.run(async () => {
      const r = await fn();
      const d = r?.data;
      if (d && 'reply' in d) setResult(`${label}: ${d.reply ?? '(no reply sent)'}${d.expectsKey ? '\n(waiting for a key press)' : ''}`);
      else setResult(d ? JSON.stringify(d) : null);
      await reload();
    });

  const numbers = [...new Set((data?.messages || []).map((m) => m.to))];
  return (
    <div className="space-y-6">
      <PageHeader eyebrow={`Driver: ${data?.driver || '…'} · time scale ${data?.timeScale ?? 1}`} title={import.meta.env.DEV ? 'Dev outbox' : 'Test outbox'}>
        Messages the app would have sent. Refreshes every few seconds.
      </PageHeader>
      {!import.meta.env.DEV && (
        <p className="rounded-lg bg-caution-soft px-3 py-2 text-sm text-caution">
          Test tools are on for this server (ENABLE_TEST_TOOLS). This page shows every account's verification codes and can reply as any
          phone, so use test accounts only. It switches off by itself once Twilio is connected.
        </p>
      )}
      <ErrorNote>
        {error === 'Not found' ? 'Test tools are off on this server. They need ENABLE_TEST_TOOLS=true and no Twilio sending.' : error || action.error}
      </ErrorNote>
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" disabled={action.busy} onClick={() => run(() => api.post('/dev/tick'))}>
          Run all jobs now
        </button>
      </div>
      {result && <pre className="overflow-x-auto rounded-lg bg-card p-3 text-sm whitespace-pre-wrap">{result}</pre>}

      <Section title="Reply by SMS as…">
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => api.post('/dev/sms', reply), 'MediMind replied');
          }}
        >
          <input list="numbers" className="sm:w-56" placeholder="+16045550123" value={reply.from} onChange={(e) => setReply({ ...reply, from: e.target.value })} />
          <datalist id="numbers">
            {numbers.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
          <input className="flex-1" value={reply.body} onChange={(e) => setReply({ ...reply, body: e.target.value })} />
          <button className="btn-secondary">Send reply</button>
        </form>
        <p className="mt-2 text-sm text-muted">
          Patients: 1 took all · 2 remind me later · 3 skipped or took some · then 1 / 2 per medication · UNDO. Caretakers: OK to
          acknowledge an alert. A reply answers the last question sent to that number.
        </p>
      </Section>

      <Section title={`Emails kept here (${data?.mailDriver === 'capture' ? 'no RESEND_API_KEY: nothing is sent' : 'test addresses are never sent'})`}>
        {!data?.emails?.length ? (
          <p className="text-sm text-muted">None yet. Mail to real addresses goes out through Resend and isn't listed here.</p>
        ) : (
          <ul className="divide-y divide-line">
            {data.emails.map((m, i) => (
              <li key={i} className="py-3">
                <p className="text-sm">
                  <span className="font-medium">{m.to}</span> <span className="text-muted">· {new Date(m.at).toLocaleTimeString()}</span>
                </p>
                <p className="font-medium">{m.subject}</p>
                <p className="mt-1 text-sm break-words whitespace-pre-wrap text-ink-soft">
                  {m.text.split(/(https?:\/\/\S+)/).map((part, j) =>
                    /^https?:\/\//.test(part) ? (
                      <a key={j} href={part} className="text-brand underline">
                        {part}
                      </a>
                    ) : (
                      part
                    ),
                  )}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {data?.verificationCodes?.length > 0 && (
        <Section title="Verification codes (SMS/call)">
          <ul className="space-y-1 text-sm">
            {data.verificationCodes.map((v, i) => (
              <li key={i}>
                <span className="font-medium">{v.to}</span>: {v.body}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Messages">
        <ul className="divide-y divide-line">
          {data?.messages.map((m) => (
            <li key={m.id} className="py-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="rounded bg-sage-soft px-2 font-medium">{m.channel === 'voice' ? '📞 call' : '💬 sms'}</span>
                <span className="font-medium">{m.to}</span>
                <span className="text-muted">
                  {m.kind} · {m.tier} · {new Date(m.createdAt).toLocaleTimeString()}
                </span>
                <span className={`rounded-full px-2 font-medium ${['failed', 'undelivered'].includes(m.status) ? 'bg-missed-soft text-missed' : 'bg-line'}`}>{m.status}</span>
                {m.errorCode && <span className="text-missed">code {m.errorCode}</span>}
                {m.callStep && <span className="text-muted">call: {m.callStep}</span>}
              </div>
              <p className="mt-1">{m.body}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {m.channel === 'voice' && m.gather !== 'none' && (
                  <>
                    <button className="btn-quiet text-sm" onClick={() => run(() => api.post(`/dev/voice/${m.id}/answer`), 'Call says')}>
                      Answer
                    </button>
                    {(KEYS[m.gather] || []).map((k) => (
                      <button key={k} className="btn-quiet text-sm" onClick={() => run(() => api.post(`/dev/voice/${m.id}`, { digits: k }), 'Call says')}>
                        Press {k}
                      </button>
                    ))}
                  </>
                )}
                {m.channel === 'sms' && (
                  <button className="btn-quiet text-sm" onClick={() => setReply({ ...reply, from: m.to })}>
                    Reply as this number
                  </button>
                )}
                {!['failed', 'undelivered', 'queued'].includes(m.status) && (
                  <button className="btn-quiet text-sm text-missed" onClick={() => run(() => api.post(`/dev/messages/${m.id}/status`, { status: m.channel === 'sms' ? 'undelivered' : 'failed', errorCode: '30003' }))}>
                    Make it fail
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Section>

      {data?.opsAlerts?.length > 0 && (
        <Section title="Ops alerts (dev team only)">
          <ul className="space-y-1 text-sm">
            {data.opsAlerts.map((o, i) => (
              <li key={i}>
                <span className="font-medium">{o.kind}</span>: {o.message}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
