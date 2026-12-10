import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, errorMessage } from '../../api/client.js';
import { usePatientScope } from '../../context/PatientScope.jsx';
import { useApi } from '../../hooks/useApi.js';
import DrugSearch from '../../components/DrugSearch.jsx';
import VoiceDescribe from '../../components/VoiceDescribe.jsx';
import { Lock } from 'lucide-react';
import { ErrorNote, Field, Loading, PageHeader, Segmented } from '../../components/ui.jsx';
import { DAY_LABELS } from '../../utils/format.js';

const EMPTY = {
  name: '',
  dpdDrugCode: '',
  din: '',
  dosageForm: '',
  strength: '',
  scheduleType: 'scheduled',
  schedule: { times: ['08:00'], daysOfWeek: [] },
  prnInstructions: '',
  urgency: 'standard',
  // null until chosen: follows urgency (critical = exact time).
  exactTime: null,
  supply: { quantityOnHand: '', unitsPerDose: 1 },
  refillThreshold: '',
  notes: '',
  textLabel: '',
};

const ALL_GROUPS = ['identity', 'dosage', 'schedule', 'times', 'urgency', 'extras'];

function FormSection({ n, title, locked, children }) {
  return (
    <fieldset className="card min-w-0 p-4 sm:p-6" disabled={locked}>
      <legend className="sr-only">{title}</legend>
      <div className="mb-4 flex items-center gap-3">
        <span className="grid size-7 place-items-center rounded-full bg-brand-soft text-sm font-medium text-brand">{n}</span>
        <h2 className="text-lg">{title}</h2>
        {locked && (
          <span className="ml-auto flex items-center gap-1 text-sm text-muted">
            <Lock className="size-3.5" aria-hidden /> Locked
          </span>
        )}
      </div>
      <div className="space-y-4">{children}</div>
    </fieldset>
  );
}

function toForm(m) {
  if (!m) return EMPTY;
  return {
    ...EMPTY,
    ...m,
    dpdDrugCode: m.dpdDrugCode || '',
    din: m.din || '',
    schedule: { times: m.schedule?.times?.length ? m.schedule.times : ['08:00'], daysOfWeek: m.schedule?.daysOfWeek || [] },
    supply: { quantityOnHand: m.supply?.quantityOnHand ?? '', unitsPerDose: m.supply?.unitsPerDose ?? 1 },
    refillThreshold: m.refillThreshold ?? '',
    strength: m.strength || '',
    notes: m.notes || '',
    prnInstructions: m.prnInstructions || '',
    dosageForm: m.dosageForm || '',
    exactTime: Boolean(m.exactTime),
    textLabel: m.textLabel || '',
  };
}

// Loads the medication (when editing), then renders the form with it.
export default function MedicationForm() {
  const { medicationId } = useParams();
  const { patientId } = usePatientScope();
  const existing = useApi(medicationId ? `/patients/${patientId}/medications/${medicationId}` : null);
  if (medicationId && existing.loading) return <Loading />;
  if (medicationId && !existing.data) return <ErrorNote>{existing.error}</ErrorNote>;
  return (
    <MedicationFormInner
      key={medicationId || 'new'}
      medicationId={medicationId}
      initialForm={toForm(existing.data?.medication)}
      initialDrug={existing.data?.drug || null}
      rules={medicationId ? existing.data.editRules : { groups: ALL_GROUPS, lockedReason: null }}
    />
  );
}

// Fields you can't change are shown disabled with the reason, never hidden.
function MedicationFormInner({ medicationId, initialForm, initialDrug, rules }) {
  const { patientId, base } = usePatientScope();
  const navigate = useNavigate();
  const [form, setForm] = useState(initialForm);
  const [drug, setDrug] = useState(initialDrug);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  // FR-14: a medication found by voice needs an explicit check before it is
  // saved. Typing a new name clears both.
  const [viaVoice, setViaVoice] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  // "Describe it by voice": the matches for the name that was said, and
  // whether other fields were filled in from speech too.
  const [voiceSearch, setVoiceSearch] = useState(null);
  const [voiceFilled, setVoiceFilled] = useState(false);

  const can = (g) => rules.groups.includes(g);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  // Fills only what was clearly said; the person picks the real medication
  // and must tick the check box before saving.
  const applyVoice = ({ fields: v, results, transcript }) => {
    setForm((f) => ({
      ...f,
      ...(v.name ? { name: v.name, dpdDrugCode: '', din: '' } : {}),
      ...(v.strength ? { strength: v.strength } : {}),
      ...(v.scheduleType ? { scheduleType: v.scheduleType } : {}),
      schedule: { ...f.schedule, ...(v.times ? { times: v.times } : {}), ...(v.daysOfWeek ? { daysOfWeek: v.daysOfWeek } : {}) },
      supply: {
        ...f.supply,
        ...(v.quantityOnHand != null ? { quantityOnHand: v.quantityOnHand } : {}),
        ...(v.unitsPerDose != null ? { unitsPerDose: v.unitsPerDose } : {}),
      },
      ...(v.refillThreshold != null ? { refillThreshold: v.refillThreshold } : {}),
    }));
    if (v.name) setDrug(null);
    setVoiceSearch((s) => ({ results: results || [], heard: v.name || transcript, n: (s?.n || 0) + 1 }));
    setViaVoice(true);
    setVoiceFilled(true);
    setReviewed(false);
  };
  const exactTime = form.exactTime ?? form.urgency === 'critical';
  const setSchedule = (patch) => setForm((f) => ({ ...f, schedule: { ...f.schedule, ...patch } }));

  const payload = () => {
    const num = (v) => (v === '' || v == null ? null : Number(v));
    const all = {
      name: form.name,
      dpdDrugCode: form.dpdDrugCode ? String(form.dpdDrugCode) : null,
      din: form.din || null,
      dosageForm: form.dosageForm || null,
      strength: form.strength || null,
      scheduleType: form.scheduleType,
      schedule: form.schedule,
      prnInstructions: form.prnInstructions || null,
      exactTime,
      urgency: form.urgency,
      supply: { quantityOnHand: num(form.supply.quantityOnHand), unitsPerDose: Number(form.supply.unitsPerDose) || 1 },
      refillThreshold: num(form.refillThreshold),
      notes: form.notes || null,
      textLabel: form.textLabel.trim() || null,
    };
    if (!medicationId) return all;
    // Only send what this person may change.
    const out = {};
    if (can('identity')) Object.assign(out, { name: all.name, dpdDrugCode: all.dpdDrugCode, din: all.din, dosageForm: all.dosageForm });
    if (can('dosage')) out.strength = all.strength;
    if (can('schedule')) Object.assign(out, { scheduleType: all.scheduleType, schedule: all.schedule, prnInstructions: all.prnInstructions, exactTime: all.exactTime });
    else if (can('times')) out.schedule = { times: all.schedule.times, daysOfWeek: all.schedule.daysOfWeek };
    if (can('urgency')) out.urgency = all.urgency;
    if (can('extras')) Object.assign(out, { supply: all.supply, refillThreshold: all.refillThreshold, notes: all.notes, textLabel: all.textLabel });
    return out;
  };

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const res = medicationId
        ? await api.patch(`/patients/${patientId}/medications/${medicationId}`, payload())
        : await api.post(`/patients/${patientId}/medications`, payload());
      navigate(`${base}/medications/${res.data.medication.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const scheduleLocked = !can('schedule');
  const timesLocked = !can('schedule') && !can('times');

  return (
    <form onSubmit={submit} className="stagger mx-auto max-w-3xl space-y-5">
      <PageHeader eyebrow={medicationId ? 'Edit medication' : 'New medication'} title={medicationId ? form.name || 'Medication' : 'Add a medication'} />
      {rules.lockedReason && (
        <p className="flex items-start gap-2.5 rounded-xl border border-line bg-card px-4 py-3 text-ink-soft">
          <Lock className="mt-1 size-4 shrink-0 text-muted" aria-hidden />
          {rules.lockedReason}
        </p>
      )}

      {!medicationId && rules.groups.length === ALL_GROUPS.length && <VoiceDescribe onResult={applyVoice} />}

      <FormSection n={1} title="Identity" locked={!can('identity')}>
        <Field label="Medication name" htmlFor="med-name" hint="Search Health Canada's Drug Product Database, or type the name if it isn't listed.">
          <DrugSearch
            key={`search-${voiceSearch?.n || 0}`}
            initialResults={voiceSearch?.results}
            initialHeard={voiceSearch?.heard}
            value={form.name}
            disabled={!can('identity')}
            onTextChange={(name) => {
              set({ name, dpdDrugCode: '', din: '' });
              setDrug(null);
              setViaVoice(voiceFilled);
              setReviewed(false);
            }}
            onSelect={async (r, name, { viaVoice: fromVoice }) => {
              // Strength, form and DIN come from the matched record (FR-14);
              // the person can still adjust them before saving.
              set({
                name,
                dpdDrugCode: String(r.drugCode),
                din: /^\d{8}$/.test(r.din || '') ? r.din : '',
                dosageForm: r.dosageForms?.[0] || '',
                strength: r.strengths?.join(' / ') || '',
              });
              setViaVoice(fromVoice || voiceFilled);
              setReviewed(false);
              try {
                const { data } = await api.get(`/drugs/${r.drugCode}`);
                setDrug(data.drug);
              } catch {
                setDrug(null);
              }
            }}
          />
        </Field>
        {drug && (
          <div className="rounded-xl border border-line bg-paper p-4">
            <p className="text-sm text-muted">About this medication</p>
            <p className="mt-1">
              <span className="font-medium">{drug.ingredientNames?.join(', ')}</span> · {drug.dosageForms?.join(', ')} · DIN {form.din || drug.din}
            </p>
            <p className="mt-2 text-ink-soft">
              Side effects and warnings are in the official product monograph:{' '}
              <a href={drug.productInfoUrl} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-4">
                Health Canada product information
              </a>
            </p>
            <p className="mt-2 text-xs text-muted">
              General information only, not medical advice. Ask your pharmacist or doctor about side effects.
            </p>
          </div>
        )}
        <Field label="Form" htmlFor="dosageForm">
          <input id="dosageForm" value={form.dosageForm || ''} onChange={(e) => set({ dosageForm: e.target.value })} placeholder="Tablet, capsule…" />
        </Field>
      </FormSection>

      <FormSection n={2} title="Dosage" locked={!can('dosage')}>
        <Field label="Strength / amount" htmlFor="strength">
          <input id="strength" value={form.strength} onChange={(e) => set({ strength: e.target.value })} placeholder="e.g. 500 mg, 1 tablet" />
        </Field>
      </FormSection>

      <FormSection n={3} title="Schedule" locked={timesLocked}>
        <Segmented label="Schedule type" value={form.scheduleType} disabled={scheduleLocked} onChange={(v) => set({ scheduleType: v })} options={[['scheduled', 'Scheduled'], ['prn', 'As needed']]} />
        {scheduleLocked && can('times') && <p className="text-sm text-muted">You can adjust reminder times and days.</p>}

        {form.scheduleType === 'scheduled' ? (
          <>
            <div>
              <label>Reminder times (patient's local time)</label>
              <ul className="mt-2 space-y-2">
                {form.schedule.times.map((t, i) => (
                  <li key={i} className="flex items-center gap-2">
                    <input
                      type="time"
                      aria-label={`Time ${i + 1}`}
                      value={t}
                      onChange={(e) => setSchedule({ times: form.schedule.times.map((x, j) => (j === i ? e.target.value : x)) })}
                    />
                    {form.schedule.times.length > 1 && (
                      <button type="button" className="btn-quiet" onClick={() => setSchedule({ times: form.schedule.times.filter((_, j) => j !== i) })}>
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <button type="button" className="btn-quiet mt-2" onClick={() => setSchedule({ times: [...form.schedule.times, '12:00'] })}>
                + Add a time
              </button>
            </div>
            <div>
              <label>Days</label>
              <p className="text-sm text-muted">Leave all unselected for every day.</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {DAY_LABELS.map((d, i) => {
                  const on = form.schedule.daysOfWeek.includes(i);
                  return (
                    <button
                      type="button"
                      key={d}
                      aria-pressed={on}
                      onClick={() =>
                        setSchedule({ daysOfWeek: on ? form.schedule.daysOfWeek.filter((x) => x !== i) : [...form.schedule.daysOfWeek, i].sort() })
                      }
                      className={`min-h-10 w-13 rounded-lg border text-sm font-medium transition-colors ${on ? 'border-brand bg-brand-soft text-brand' : 'border-line-strong bg-card text-ink-soft hover:bg-paper'}`}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
            </div>
            <label className="flex cursor-pointer gap-3 rounded-xl border border-line p-4 font-normal hover:bg-paper">
              <input
                type="checkbox"
                className="mt-1 accent-brand"
                checked={exactTime}
                disabled={scheduleLocked}
                onChange={(e) => set({ exactTime: e.target.checked })}
              />
              <span>
                <span className="block font-medium text-ink">Remind at exactly this time</span>
                <span className="text-sm text-ink-soft">
                  Doses within 30 minutes of each other normally share one reminder. Turn this on for a medication that must be taken
                  apart from others (some thyroid, antibiotic and bone medications). On by default for critical medications.
                </span>
              </span>
            </label>
          </>
        ) : (
          <Field label="Take as needed for…" htmlFor="prn" hint="As-needed medications don't get reminders.">
            <input id="prn" value={form.prnInstructions} disabled={scheduleLocked} onChange={(e) => set({ prnInstructions: e.target.value })} placeholder="e.g. headache" />
          </Field>
        )}
      </FormSection>

      <FormSection n={4} title="Urgency" locked={!can('urgency')}>
        <p className="text-ink-soft">How urgent is it if a dose is missed?</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            ['standard', 'Standard', 'Missed after an hour; caretakers alerted then.'],
            ['critical', 'Critical', 'Faster follow-up; missed after 30 minutes.'],
          ].map(([v, l, d]) => (
            <label key={v} className={`flex cursor-pointer gap-3 rounded-xl border p-4 font-normal transition-colors ${form.urgency === v ? 'border-brand bg-brand-soft/60' : 'border-line hover:bg-paper'}`}>
              <input type="radio" name="urgency" className="mt-1 accent-brand" checked={form.urgency === v} onChange={() => set({ urgency: v })} />
              <span>
                <span className="block font-medium text-ink">{l}</span>
                <span className="text-sm text-ink-soft">{d}</span>
              </span>
            </label>
          ))}
        </div>
      </FormSection>

      <FormSection n={5} title="Extras" locked={!can('extras')}>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="On hand" htmlFor="qty" hint="Pills/doses left (optional)">
            <input id="qty" type="number" min="0" value={form.supply.quantityOnHand} onChange={(e) => set({ supply: { ...form.supply, quantityOnHand: e.target.value } })} />
          </Field>
          <Field label="Per dose" htmlFor="per">
            <input id="per" type="number" min="0" step="0.5" value={form.supply.unitsPerDose} onChange={(e) => set({ supply: { ...form.supply, unitsPerDose: e.target.value } })} />
          </Field>
          <Field label="Refill reminder at" htmlFor="refill" hint="Remind me when this many are left">
            <input id="refill" type="number" min="0" value={form.refillThreshold} onChange={(e) => set({ refillThreshold: e.target.value })} />
          </Field>
        </div>
        <Field label="Notes" htmlFor="notes">
          <textarea id="notes" rows={3} value={form.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="e.g. take with food" />
        </Field>
        <Field
          label="Name in texts and calls"
          htmlFor="textLabel"
          hint="Reminders name each medication, and anyone who sees the phone can read them. Optional: a private name to use instead."
        >
          <input id="textLabel" maxLength={40} value={form.textLabel} onChange={(e) => set({ textLabel: e.target.value })} placeholder="e.g. heart pill" />
        </Field>
      </FormSection>

      {!medicationId && form.name && (
        <section className={`card p-4 sm:p-5 ${viaVoice ? 'border-caution/40' : ''}`} aria-label="Review before saving">
          <p className="text-sm text-muted">You're adding</p>
          <p className="mt-0.5 text-lg font-semibold">
            {form.name}
            {form.strength && <span className="font-normal text-ink-soft"> · {form.strength}</span>}
          </p>
          <p className="text-sm text-ink-soft">
            {[form.dosageForm, form.din && `DIN ${form.din}`, !form.dpdDrugCode && 'Not matched to a Health Canada record'].filter(Boolean).join(' · ')}
          </p>
          {viaVoice && (
            <label className="mt-3 flex items-start gap-3 font-normal text-ink">
              <input type="checkbox" className="mt-1 size-4 accent-brand" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
              <span>
                I've checked this is the right medication
                <span className="block text-sm text-muted">
                  It was found from what you said. Drug names can sound alike, so compare it with your label.
                  {voiceFilled && ' The times and amounts were filled in from what you said too: check them above.'}
                </span>
              </span>
            </label>
          )}
        </section>
      )}

      <ErrorNote>{error}</ErrorNote>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-3">
        <Link to={medicationId ? `${base}/medications/${medicationId}` : `${base}/medications`} className="btn-secondary">
          Cancel
        </Link>
        <button className="btn-primary" disabled={saving || !form.name || !rules.groups.length || (viaVoice && !reviewed)}>
          {medicationId ? 'Save changes' : 'Add medication'}
        </button>
      </div>
    </form>
  );
}
