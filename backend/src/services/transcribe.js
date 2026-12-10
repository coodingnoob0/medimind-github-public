import { env } from '../config/env.js';
import { HttpError } from '../utils/httpError.js';

// Groq Whisper speech-to-text for adding a medication: either just the
// name (the search box's microphone) or a whole description ("describe it
// by voice", parsed in voiceEntry.js). The name is only ever used as a
// search query; a person still picks the medication from real DPD results
// and checks every field. Never auto-submitted.
const PROMPTS = {
  name: 'The speaker is saying the name of a medication, for example metformin, atorvastatin, levothyroxine.',
  describe:
    'The speaker describes a medication to add: its name and strength, when they take it, how many they have and how many per dose. ' +
    'For example: Add metformin 500 mg at 8 am and 8 pm every day. I have 60 on hand and take 1 per dose.',
};

export async function transcribe(buffer, mimetype, filename = 'audio.webm', { mode = 'name' } = {}) {
  if (!env.groqApiKey) throw new HttpError(503, 'Voice entry is not configured');
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimetype }), filename);
  form.append('model', 'whisper-large-v3-turbo');
  form.append('language', 'en');
  form.append('response_format', 'json');
  // Nudges the model toward drug-name spelling and the shape of what's said.
  form.append('prompt', PROMPTS[mode] || PROMPTS.name);
  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.groqApiKey}` },
    body: form,
    signal: AbortSignal.timeout(30 * 1000),
  });
  if (!res.ok) throw new HttpError(502, 'Transcription failed');
  const data = await res.json();
  return String(data.text || '').trim().replace(/[.?!]+$/, '');
}
