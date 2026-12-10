import mongoose from 'mongoose';

// Dedup for inbound Twilio webhooks (replies, DTMF, status callbacks).
// dedupKey combines the SID with the event kind and status, since one SID
// legitimately gets several status callbacks (sent, then delivered).
const webhookEventSchema = new mongoose.Schema({
  dedupKey: { type: String, required: true },
  sid: { type: String, required: true },
  kind: { type: String, enum: ['sms_inbound', 'sms_status', 'voice_inbound', 'voice_gather', 'voice_status'], required: true },
  receivedAt: { type: Date, default: Date.now },
});

webhookEventSchema.index({ dedupKey: 1 }, { unique: true });
webhookEventSchema.index({ receivedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 });

export const WebhookEvent = mongoose.model('WebhookEvent', webhookEventSchema);
