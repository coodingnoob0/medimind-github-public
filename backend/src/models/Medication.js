import mongoose from 'mongoose';

// source/owner gate edits: provider-sourced medications are read-only to
// the patient; caretakers with edit access may only adjust schedule times.
const medicationSchema = new mongoose.Schema(
  {
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    source: { type: String, enum: ['patient', 'provider'], required: true },
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },

    // Identity
    name: { type: String, required: true, trim: true },
    dpdDrugCode: String, // Health Canada DPD reference, when picked from autocomplete
    // Drug Identification Number, filled from the matched DPD record (FR-14).
    din: { type: String, trim: true, match: /^\d{8}$/ },
    dosageForm: String,

    // Dosage
    strength: { type: String, trim: true },

    // Schedule. Times are wall-clock strings in the PATIENT's timezone;
    // UTC fire times are computed fresh per occurrence so DST can't drift.
    scheduleType: { type: String, enum: ['scheduled', 'prn'], required: true },
    schedule: {
      times: [{ type: String, match: /^\d{2}:\d{2}$/ }],
      // 0 = Sunday ... 6 = Saturday; empty means every day
      daysOfWeek: [{ type: Number, min: 0, max: 6 }],
      startDate: Date,
      endDate: Date,
    },
    prnInstructions: { type: String, trim: true },

    urgency: { type: String, enum: ['standard', 'critical'], default: 'standard' },
    // "Take at exactly this time": never combined with reminders for doses
    // at other times (medications that must be spaced from others). On by
    // default for critical medications (services/medications.js).
    exactTime: { type: Boolean, default: false },
    // What texts and calls call this medication ("heart pill"). Empty means
    // name and strength.
    textLabel: { type: String, trim: true, maxlength: 40 },

    // Extras. Supply is decremented on each confirmed dose; a refill
    // reminder goes out once when it drops to refillThreshold.
    supply: {
      quantityOnHand: { type: Number, min: 0 },
      unitsPerDose: { type: Number, min: 0, default: 1 },
    },
    refillThreshold: { type: Number, min: 0 },
    refillNotifiedAt: Date,
    notes: { type: String, trim: true, maxlength: 2000 },

    status: { type: String, enum: ['active', 'discontinued'], default: 'active' },
    discontinuedAt: Date,
  },
  { timestamps: true },
);

medicationSchema.index({ patient: 1, status: 1 });

export const Medication = mongoose.model('Medication', medicationSchema);
