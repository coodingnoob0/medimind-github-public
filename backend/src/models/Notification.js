import mongoose from 'mongoose';

// In-app notifications (the bell). Separate from SMS/voice: these are only
// seen inside the app, so they can name medications. Text that contains a
// time is rendered by the client from data.at in the viewer's timezone.
export const NOTIFICATION_KINDS = [
  'dose_upcoming',
  'dose_missed',
  'dose_confirmed_late',
  'delivery_failed',
  'refill_low',
  'link_request',
  'link_confirm',
  'link_accepted',
  'provider_alert',
  'alert_handled',
];

const notificationSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: NOTIFICATION_KINDS, required: true },
    title: { type: String, required: true },
    body: String,
    // In-app path to open, e.g. /me/dashboard
    link: String,
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    data: mongoose.Schema.Types.Mixed,
    dedupKey: String,
    readAt: Date,
    // Cleared by the user: hidden from the bell. Kept (not deleted) so a
    // job re-creating the same notification hits the dedup key instead of
    // bringing it back.
    clearedAt: Date,
  },
  { timestamps: true },
);

notificationSchema.index({ user: 1, createdAt: -1 });
notificationSchema.index({ user: 1, readAt: 1 });
notificationSchema.index({ dedupKey: 1 }, { unique: true, partialFilterExpression: { dedupKey: { $type: 'string' } } });
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 24 * 3600 });

export const Notification = mongoose.model('Notification', notificationSchema);
