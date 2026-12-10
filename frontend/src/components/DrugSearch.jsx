import { useEffect, useRef, useState } from 'react';
import { Mic, Search, Square } from 'lucide-react';
import { api, errorMessage } from '../api/client.js';
import { useApi } from '../hooks/useApi.js';

const titleCase = (s) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());

// Autocomplete against the cached Health Canada DPD. Voice input only
// fills the search box; the person must still pick a real result, because
// sound-alike drug names are a genuine safety risk.
// initialResults / initialHeard: matches already found for a name said by
// voice ("Describe it by voice"); the parent remounts this with a new key.
export default function DrugSearch({ value, onSelect, onTextChange, disabled, initialResults, initialHeard }) {
  const [query, setQuery] = useState(value || '');
  const [results, setResults] = useState(initialResults || []);
  const [open, setOpen] = useState(Boolean(initialResults?.length));
  const [heard, setHeard] = useState(initialHeard || null);
  const [recording, setRecording] = useState(false);
  const [voiceError, setVoiceError] = useState(null);
  const recorder = useRef(null);
  const voice = useApi('/drugs/voice');
  const skipSearch = useRef(Boolean(initialResults));

  useEffect(() => {
    if (skipSearch.current) {
      skipSearch.current = false;
      return undefined;
    }
    if (disabled || query.trim().length < 2) return undefined;
    const t = setTimeout(async () => {
      try {
        const { data } = await api.get('/drugs/search', { params: { q: query } });
        setResults(data.results);
        setOpen(true);
      } catch {
        setResults([]);
      }
    }, 200);
    return () => clearTimeout(t);
  }, [query, disabled]);

  const pick = (r) => {
    const name = titleCase(r.brandName);
    skipSearch.current = true;
    setQuery(name);
    setOpen(false);
    // Tell the form when the match came from a voice transcript, so it can
    // ask for an explicit check before saving (FR-14).
    const viaVoice = Boolean(heard);
    setHeard(null);
    onSelect(r, name, { viaVoice });
  };

  const startVoice = async () => {
    setVoiceError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks = [];
      const rec = new MediaRecorder(stream);
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
        const form = new FormData();
        form.append('audio', new Blob(chunks, { type: rec.mimeType }), 'speech.webm');
        try {
          const { data } = await api.post('/drugs/transcribe', form);
          skipSearch.current = true;
          setQuery(data.transcript);
          setHeard(data.transcript);
          setResults(data.results);
          setOpen(true);
        } catch (err) {
          setVoiceError(errorMessage(err, 'Could not understand the recording'));
        }
      };
      recorder.current = rec;
      rec.start();
      setRecording(true);
      setTimeout(() => rec.state === 'recording' && rec.stop(), 6000);
    } catch {
      setVoiceError('Microphone access was blocked');
    }
  };

  const voiceEnabled = voice.data?.enabled;
  const shown = !disabled && query.trim().length >= 2 ? results : [];
  return (
    <div className="relative">
      <div className="relative flex">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
        <input
          id="med-name"
          role="combobox"
          aria-expanded={open}
          aria-controls="drug-results"
          aria-autocomplete="list"
          className="w-full rounded-r-none pl-9!"
          value={query}
          disabled={disabled}
          placeholder="Start typing a medication name"
          onChange={(e) => {
            setQuery(e.target.value);
            setHeard(null);
            onTextChange?.(e.target.value);
          }}
          onFocus={() => shown.length && setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          autoComplete="off"
        />
        <button
          type="button"
          className={`grid w-12 shrink-0 place-items-center rounded-r-lg border border-l-0 border-line-strong ${recording ? 'bg-missed text-white' : 'bg-card text-ink-soft hover:bg-paper'} disabled:cursor-not-allowed disabled:opacity-40`}
          disabled={disabled || !voiceEnabled}
          onClick={() => (recording ? recorder.current?.stop() : startVoice())}
          aria-label={recording ? 'Stop recording' : 'Say the medication name'}
          title={voiceEnabled ? 'Say the medication name' : 'Voice entry is not configured'}
        >
          {recording ? <Square className="size-4" aria-hidden /> : <Mic className="size-4.5" aria-hidden />}
        </button>
      </div>
      {heard && (
        <p className="mt-2 rounded-lg bg-caution-soft px-3 py-2 text-sm text-caution">
          We heard “{heard}”. Pick the exact medication from the list; check the spelling carefully.
        </p>
      )}
      {voiceError && <p className="mt-1 text-sm text-missed">{voiceError}</p>}
      {open && shown.length > 0 && (
        <ul id="drug-results" role="listbox" className="absolute z-10 mt-1 max-h-80 w-full overflow-auto rounded-xl border border-line bg-card py-1 shadow-(--shadow-pop)">
          {shown.map((r) => (
            <li key={r.drugCode} role="option" aria-selected="false">
              <button type="button" className="block w-full px-4 py-2.5 text-left hover:bg-paper" onMouseDown={() => pick(r)}>
                <span className="font-medium">{titleCase(r.brandName)}</span>
                <span className="text-ink-soft"> · {r.strengths?.join(', ')}</span>
                <span className="block text-sm text-muted">
                  {r.ingredientNames?.map(titleCase).join(', ')} · {r.dosageForms?.join(', ')} · DIN {r.din}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
