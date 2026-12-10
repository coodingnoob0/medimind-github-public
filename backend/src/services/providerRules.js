import { AlertRule, DoseOccurrence, PatientProviderLink, ProviderAlert, User } from '../models/index.js';
import { deliverableChannels } from '../utils/channels.js';
import { quietHoursEnd } from '../utils/time.js';
import { queueMessage } from './outbound.js';
import { notify } from './notify.js';

// Provider alert rules: a separate, pull-first system. Evaluated every 15
// minutes; each rule produces at most one open alert per patient until the
// provider acknowledges it. Push (SMS/voice) only for channels the provider
// opted into on that rule, respecting the provider's own quiet hours.

function describe(rule) {
  const c = rule.condition;
  if (c.type === 'missed_continuous_hours') return `No confirmed dose for ${c.hours}+ hours after a missed dose`;
  return `${c.count}+ missed doses in ${c.days} day(s)`;
}

export async function ruleTriggered(rule, patientId, now = new Date()) {
  const c = rule.condition;
  if (c.type === 'missed_continuous_hours') {
    const since = new Date(now.getTime() - c.hours * 3600 * 1000);
    // A miss at least `hours` ago, and nothing confirmed since it.
    const firstMiss = await DoseOccurrence.findOne({
      patient: patientId,
      state: 'missed',
      scheduledTime: { $lte: since, $gte: new Date(since.getTime() - 7 * 24 * 3600 * 1000) },
    }).sort({ scheduledTime: -1 });
    if (!firstMiss) return false;
    const confirmedSince = await DoseOccurrence.exists({
      patient: patientId,
      state: 'confirmed',
      scheduledTime: { $gte: firstMiss.scheduledTime },
    });
    return !confirmedSince;
  }
  const count = await DoseOccurrence.countDocuments({
    patient: patientId,
    state: 'missed',
    scheduledTime: { $gte: new Date(now.getTime() - c.days * 24 * 3600 * 1000) },
  });
  return count >= c.count;
}

// Patient-specific rules override the provider-wide default of the same type.
export async function effectiveRules(providerId, patientId) {
  const rules = await AlertRule.find({ provider: providerId, active: true, patient: { $in: [null, patientId] } });
  const specificTypes = new Set(rules.filter((r) => r.patient).map((r) => r.condition.type));
  return rules.filter((r) => r.patient || !specificTypes.has(r.condition.type));
}

export async function evaluateProviderRules(now = new Date()) {
  const links = await PatientProviderLink.find({ status: 'approved' }).lean();
  let created = 0;
  for (const link of links) {
    const rules = await effectiveRules(link.provider, link.patient);
    for (const rule of rules) {
      if (await ProviderAlert.exists({ rule: rule._id, patient: link.patient, open: true })) continue;
      if (!(await ruleTriggered(rule, link.patient, now))) continue;
      let alert;
      try {
        alert = await ProviderAlert.create({
          provider: link.provider,
          patient: link.patient,
          rule: rule._id,
          summary: describe(rule),
          triggeredAt: now,
        });
      } catch (err) {
        if (err.code === 11000) continue;
        throw err;
      }
      created += 1;
      const patient = await User.findById(link.patient).select('name');
      await notify(link.provider, {
        kind: 'provider_alert',
        title: `${patient?.name}: ${alert.summary}`,
        link: `/provider/patients/${link.patient}/dashboard`,
        patient: link.patient,
        dedupKey: `palert:${alert.id}`,
      });
      await pushAlert(alert, rule, now);
    }
  }
  return created;
}

async function pushAlert(alert, rule, now) {
  const push = rule.channels.filter((c) => c !== 'in_app');
  if (!push.length) return;
  const provider = await User.findById(alert.provider);
  const patient = await User.findById(alert.patient);
  const sendAt = quietHoursEnd(now, provider.quietHours, provider.timezone) || now;
  const firstName = patient.name.split(' ')[0];
  for (const channel of push) {
    const phones = deliverableChannels(provider, channel === 'sms' ? 'escalation_sms' : 'escalation_voice');
    for (const phone of phones) {
      await queueMessage({
        kind: 'provider_alert',
        patient: alert.patient,
        providerAlert: alert._id,
        tier: 'provider_alert',
        dedupKey: `provider_alert:${alert.id}:${channel}:${phone.value}`,
        channel,
        recipient: provider._id,
        to: phone.value,
        body:
          channel === 'sms'
            ? `MediMind alert for your patient ${firstName}: ${alert.summary}. Details in your dashboard.`
            : `This is MediMind with an alert for your patient ${firstName}. ${alert.summary}. Press 1 to acknowledge.`,
        gather: channel === 'voice' ? 'alert_ack' : 'none',
        nextAttemptAt: sendAt,
      });
    }
  }
}
