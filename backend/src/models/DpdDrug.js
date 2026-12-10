import mongoose from 'mongoose';

// Local cache of Health Canada's Drug Product Database, refreshed by the
// dpd-sync job and indexed into Meilisearch for autocomplete.
const dpdDrugSchema = new mongoose.Schema(
  {
    drugCode: { type: Number, required: true },
    din: String,
    brandName: String,
    company: String,
    classDescription: String,
    ingredients: [{ name: String, strength: String, unit: String }],
    dosageForms: [String],
    routes: [String],
    status: String,
    syncedAt: Date,
  },
  { timestamps: true },
);

dpdDrugSchema.index({ drugCode: 1 }, { unique: true });
dpdDrugSchema.index({ brandName: 1 });

export const DpdDrug = mongoose.model('DpdDrug', dpdDrugSchema);
