import mongoose from 'mongoose';

const sideEffectNoteSchema = new mongoose.Schema(
  {
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    medication: { type: mongoose.Schema.Types.ObjectId, ref: 'Medication', required: true },
    author: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    note: { type: String, required: true, trim: true, maxlength: 2000 },
    severity: { type: String, enum: ['mild', 'moderate', 'severe'], default: 'mild' },
  },
  { timestamps: true },
);

sideEffectNoteSchema.index({ patient: 1, medication: 1, createdAt: -1 });

export const SideEffectNote = mongoose.model('SideEffectNote', sideEffectNoteSchema);
