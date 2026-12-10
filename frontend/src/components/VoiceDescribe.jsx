import { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { api, errorMessage } from '../api/client.js';
import { useApi } from '../hooks/useApi.js';

// Recording stops by itself after this long: speech-to-text is paid per
// request and per second of audio, and a full description fits easily.
export const DESCRIBE_SECONDS = 20;

// "Describe it by voice" on the add-medication form. What's said is turned
// into form fields on the server (voiceEntry.js); onResult fills them in.
// Nothing is saved: the person picks the real medication from Health
// Canada's list and checks every field.
export default function VoiceDescribe({ onResult }) {
  const voice = useApi('/drugs/voice');
  const [phase, setPhase] = useState('idle'); // idle | listening | working
  const [left, setLeft] = useState(DESCRIBE_SECONDS);
  const [error, setError] = useState(null);
  const [last, setLast] = useState(null);
  const recorder = useRef(null);
  const ticker = useRef(null);
  const stream = useRef(null);

  // Leaving the page mid-recording releases the microphone.
  useEffect(
    () => () => {
      clearInterval(ticker.current);
      stream.current?.getTracks().forEach((t) => t.stop());
    },
    [],
  );

  if (!voice.data?.enabled) return null;

  const stop = () => {
    clearInterval(ticker.current);
    if (recorder.current?.state === 'recording') recorder.current.stop();
  };

  const start = async () => {
    setError(null);
    // Browsers only offer the microphone on https (or localhost).
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Voice entry needs a secure (https) connection. Fill the form in by hand, or open MediMind at its https address.');
      return;
    }
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError('Microphone access was blocked. Allow it in your browser, or fill the form in by hand.');
      return;
    }
    const chunks = [];
    const rec = new MediaRecorder(stream.current, { audioBitsPerSecond: 32000 });
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = async () => {
      stream.current?.getTracks().forEach((t) => t.stop());
      setPhase('working');
      const form = new FormData();
      form.append('audio', new Blob(chunks, { type: rec.mimeType }), 'speech.webm');
      try {
        const { data } = await api.post('/drugs/describe', form);
        setLast(data);
        onResult(data);
      } catch (err) {
        setError(errorMessage(err, 'Could not understand the recording. Try again, or fill the form in by hand.'));
      } finally {
        setPhase('idle');
      }
    };
    recorder.current = rec;
    rec.start();
    setLeft(DESCRIBE_SECONDS);
    setPhase('listening');
    const started = Date.now();
    ticker.current = setInterval(() => {
      const remaining = DESCRIBE_SECONDS - Math.floor((Date.now() - started) / 1000);
      setLeft(Math.max(0, remaining));
      if (remaining <= 0) stop();
    }, 250);
  };

  return (
    <section className="card p-4 sm:p-5" aria-label="Describe the medication by voice">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg">Describe it by voice</h2>
          <p className="mt-1 text-sm text-ink-soft">
            Say the name, strength, when you take it, how many you have and how many per dose. For example:{' '}
            <span className="italic">“Add metformin 500 mg at 8 am and 8 pm every day. I have 60 on hand, 1 per dose.”</span>
          </p>
        </div>
        {phase === 'listening' ? (
          <button type="button" className="btn-primary shrink-0 bg-missed! hover:bg-missed/90!" onClick={stop}>
            <Square className="size-4" aria-hidden /> Done ({left} s)
          </button>
        ) : (
          <button type="button" className="btn-secondary shrink-0" disabled={phase === 'working'} onClick={start}>
            <Mic className="size-4" aria-hidden /> {phase === 'working' ? 'Working it out…' : `Start speaking (up to ${DESCRIBE_SECONDS} s)`}
          </button>
        )}
      </div>
      {phase === 'listening' && (
        <p className="mt-3 flex items-center gap-2 text-sm text-missed" role="status">
          <span className="size-2.5 animate-pulse rounded-full bg-missed" aria-hidden /> Listening. It stops by itself in {left} seconds.
        </p>
      )}
      {error && <p className="mt-3 text-sm text-missed">{error}</p>}
      {last && phase === 'idle' && (
        <div className="mt-4 space-y-2 rounded-lg bg-caution-soft px-3 py-3 text-sm text-ink">
          <p>
            We heard: <span className="italic">“{last.transcript}”</span>
          </p>
          {last.understood.length > 0 && (
            <p>
              <span className="font-medium">Filled in:</span> {last.understood.join(' · ')}
            </p>
          )}
          {last.missing.length > 0 && (
            <p>
              <span className="font-medium">Still needed:</span> {last.missing.join(' · ')}
            </p>
          )}
          <p className="text-caution">Pick the exact medication from the list below, and check every field before saving.</p>
        </div>
      )}
    </section>
  );
}
