// Turns what someone said about a medication into form fields, e.g.
//   "add metformin 500 mg at 8 am and 8 pm daily, I have 60 on hand,
//    2 per dose" -> name, strength, times, days, supply.
//
// Deliberately rule-based, not a language model: it only fills a field
// when the words clearly say it, so it can't invent a dose amount or a
// time. Anything unclear is left empty and listed in `missing` for the
// person to fill in. The name is never trusted on its own: it's a search
// query against Health Canada's drug database, and the person picks the
// real product (sound-alike drug names are a safety risk).

const UNITS = {
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const ONES = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DOSE_UNIT = '(?:pills?|tablets?|tabs?|capsules?|caps?|puffs?|drops?|sprays?|doses?)';

// "twenty five" -> "25", "one hundred and twenty" -> "120".
function wordsToNumbers(text) {
  const out = [];
  let acc = null;
  let gap = '';
  const flush = () => {
    if (acc !== null) out.push(String(acc), gap);
    else out.push(gap);
    acc = null;
    gap = '';
  };
  for (const token of text.split(/(\s+|-)/)) {
    if (/^(\s+|-)$/.test(token) || token === '') {
      gap += token === '-' ? ' ' : token;
      continue;
    }
    const n = ONES[token] ?? UNITS[token] ?? TENS[token];
    if (n !== undefined) {
      if (acc !== null && acc >= 20 && acc % 10 === 0 && acc % 100 !== 0 && n < 10) acc += n;
      else if (acc !== null && acc >= 100 && acc % 100 === 0 && n < 100) acc += n;
      else {
        flush();
        acc = n;
      }
      gap = '';
      continue;
    }
    if (token === 'hundred' && acc !== null && acc < 10) {
      acc *= 100;
      gap = '';
      continue;
    }
    if (token === 'and' && acc !== null && acc >= 100 && acc % 100 === 0) continue;
    flush();
    out.push(token);
  }
  flush();
  return out.join('');
}

export function normalize(transcript) {
  let t = ` ${String(transcript || '').toLowerCase()} `;
  t = t.replace(/\ba\.\s?m\.?/g, ' am ').replace(/\bp\.\s?m\.?/g, ' pm ');
  t = t.replace(/o'?clock/g, ' ').replace(/\bnoon\b/g, ' 12:00 pm ').replace(/\bmidnight\b/g, ' 12:00 am ');
  t = t.replace(/[.!?;]/g, ' , ').replace(/,/g, ' , ');
  t = wordsToNumbers(t);
  t = t.replace(/(\d)(am|pm)\b/g, '$1 $2');
  return t.replace(/\s+/g, ' ');
}

const hhmm = (h, m) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

// Takes the first match of `re` out of the text (so later rules don't see
// it again) and returns it.
function take(state, re) {
  const m = state.text.match(re);
  if (m) state.text = state.text.replace(m[0], ' , ');
  return m;
}

function takeAll(state, re) {
  const found = [];
  let m;
  while ((m = take(state, re))) found.push(m);
  return found;
}

function findName(text) {
  const boundary =
    /\s(?:for|at|every|each|daily|once|twice|three times|four times|in the|on|and|i have|i've|i got|i take|i need|per|which|that|with|starting|as needed|when needed|,)\s|\s\d/;
  const lead = text.match(/\b(?:add|adding|new (?:medication|medicine)|start|starting|put in|record)\s+(.+)/);
  let candidate = lead ? lead[1] : text;
  const cut = ` ${candidate} `.search(boundary);
  if (cut >= 0) candidate = ` ${candidate} `.slice(0, cut);
  candidate = candidate
    .trim()
    .replace(/^(?:(?:i want to|i'd like to|please|can you|could you|a|an|the|some|my|new|me|medication|medicine)\s+)+/, '')
    .replace(/^(?:called|named)\s+/, '')
    .replace(/\s+(?:medicine|medication|meds|pills?|tablets?|capsules?|drug)$/, '')
    .trim();
  if (!candidate || /^(?:i|it|to|a|the)$/.test(candidate) || candidate.split(' ').length > 5) return null;
  return candidate.replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

export function parseMedicationSpeech(transcript) {
  const state = { text: normalize(transcript) };
  const result = {};
  const understood = [];
  const missing = [];

  const name = findName(state.text);
  if (name) result.name = name;

  const strength = take(state, /\b(\d+(?:\.\d+)?)\s*(mg|milligrams?|mcg|micrograms?|g|grams?|ml|millilit(?:er|re)s?|units?|iu)\b/);
  if (strength) {
    const unit = { mg: 'mg', mcg: 'mcg', g: 'g', ml: 'mL', iu: 'IU' }[strength[2]] ||
      (strength[2].startsWith('milligram') ? 'mg' : strength[2].startsWith('microgram') ? 'mcg' : strength[2].startsWith('gram') ? 'g' : strength[2].startsWith('millilit') ? 'mL' : 'units');
    result.strength = `${strength[1]} ${unit}`;
  }

  // Supply, before times, so "30 on hand" is never read as a time.
  const refill = take(state, /\bremind me (?:to refill )?(?:when|at) (?:i have |there are |i'm down to |it gets to )?(\d+)\b/);
  if (refill) result.refillThreshold = Number(refill[1]);
  const perDose =
    take(state, /\beach (?:dose|time) (?:has|is|of)?\s*(\d+)\b/) ||
    take(state, new RegExp(`\\b(\\d+)\\s+(?:${DOSE_UNIT}\\s+)?(?:per dose|each dose|a dose|at a time|each time|every time)\\b`)) ||
    take(state, new RegExp(`\\btake\\s+(\\d+)\\s+${DOSE_UNIT}\\b`));
  if (perDose) result.unitsPerDose = Number(perDose[1]);
  const onHand =
    take(state, new RegExp(`\\b(\\d+)\\s+(?:${DOSE_UNIT}\\s+)?(?:on hand|left|remaining|in (?:the|my) (?:bottle|pack|box))\\b`)) ||
    take(state, new RegExp(`\\b(?:i have|i've got|i got|have|there are)\\s+(\\d+)\\b(?!\\s*(?::|am|pm|times))(?:\\s+${DOSE_UNIT})?`));
  if (onHand) result.quantityOnHand = Number(onHand[1]);

  if (/\b(?:as needed|when needed|as required|when i need it|prn)\b/.test(state.text)) {
    result.scheduleType = 'prn';
    understood.push('As needed (no reminders)');
  } else {
    const times = new Set();
    for (const m of takeAll(state, /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/)) {
      let h = Number(m[1]) % 12;
      if (m[3] === 'pm') h += 12;
      if (Number(m[1]) <= 12 && Number(m[2] || 0) < 60) times.add(hhmm(h, Number(m[2] || 0)));
    }
    for (const m of takeAll(state, /\b(\d{1,2})(?::(\d{2}))?\s+(in the morning|in the afternoon|in the evening|at night|tonight)\b/)) {
      let h = Number(m[1]) % 12;
      if (m[3] !== 'in the morning') h += 12;
      if (Number(m[1]) <= 12) times.add(hhmm(h, Number(m[2] || 0)));
    }
    for (const m of takeAll(state, /\b([01]?\d|2[0-3]):([0-5]\d)\b/)) times.add(hhmm(Number(m[1]), Number(m[2])));
    if (times.size) {
      result.scheduleType = 'scheduled';
      result.times = [...times].sort();
    } else if (/\b(?:at|for) \d{1,2}\b/.test(state.text)) {
      missing.push('Whether the time is AM or PM');
    } else if (/\b(?:once|twice|three times|four times|\d times) (?:a|per) day\b/.test(state.text)) {
      missing.push('The times of day');
    } else {
      missing.push('The time');
    }

    const days = DAYS.flatMap((d, i) => (new RegExp(`\\b${d}s?\\b`).test(state.text) ? [i] : []));
    if (/\bweekdays\b/.test(state.text)) days.push(1, 2, 3, 4, 5);
    if (/\bweekends?\b/.test(state.text)) days.push(0, 6);
    if (days.length) result.daysOfWeek = [...new Set(days)].sort();
    else if (/\bevery other day\b/.test(state.text)) missing.push('Which days (every other day isn\'t supported; pick the days)');
  }

  if (result.name) understood.unshift(`Medication: ${result.name} (pick it from the list)`);
  else missing.unshift('The medication name');
  if (result.strength) understood.push(`Strength: ${result.strength}`);
  if (result.times) {
    const when = result.daysOfWeek ? result.daysOfWeek.map((d) => DAYS[d].slice(0, 3).replace(/^./, (c) => c.toUpperCase())).join(', ') : 'every day';
    understood.push(`Time${result.times.length > 1 ? 's' : ''}: ${result.times.join(', ')}, ${when}`);
  }
  if (result.quantityOnHand != null) understood.push(`On hand: ${result.quantityOnHand}`);
  if (result.unitsPerDose != null) understood.push(`Per dose: ${result.unitsPerDose}`);
  if (result.refillThreshold != null) understood.push(`Refill reminder at: ${result.refillThreshold}`);

  return { fields: result, understood, missing };
}
