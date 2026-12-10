// The single gate every sender uses to pick destinations. An unverified
// channel receives nothing, for any role.
export function deliverableChannels(user, purpose) {
  const flag = {
    reminder: 'useForReminders',
    escalation_sms: 'useForEscalationSms',
    escalation_voice: 'useForEscalationVoice',
  }[purpose];
  if (!flag) throw new Error(`Unknown channel purpose: ${purpose}`);
  return (user.channels || []).filter(
    (c) => c.kind === 'phone' && c.verificationStatus === 'verified' && c[flag],
  );
}
