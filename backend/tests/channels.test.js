import { deliverableChannels } from '../src/utils/channels.js';

test('unverified channels are never deliverable, even when opted in', () => {
  const user = {
    channels: [
      { kind: 'phone', value: '+16045550001', verificationStatus: 'unverified', useForReminders: true },
      { kind: 'phone', value: '+16045550002', verificationStatus: 'verified', useForReminders: true },
      { kind: 'phone', value: '+16045550003', verificationStatus: 'verified', useForReminders: false },
      { kind: 'email', value: 'a@b.test', verificationStatus: 'verified', useForReminders: true },
    ],
  };
  expect(deliverableChannels(user, 'reminder').map((c) => c.value)).toEqual(['+16045550002']);
});
