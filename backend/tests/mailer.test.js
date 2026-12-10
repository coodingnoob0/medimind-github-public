import { routeFor } from '../src/services/mailer.js';

// Resend sends real mail; test and demo addresses must never reach it.
test('reserved, never-deliverable addresses are kept, real ones are sent', () => {
  for (const to of ['pat-x@e2e.test', 'a@example.test', 'admin@medimind.local', 'x@example.com', 'y@foo.example', 'z@bad.invalid', 'q@localhost']) {
    expect(routeFor(to, 'resend')).toBe('capture');
  }
  for (const to of ['someone@gmail.com', 'ops@medimap.online', 'someone@clinic.ca']) {
    expect(routeFor(to, 'resend')).toBe('send');
  }
  // With no transport configured (dev without a key), everything is kept.
  expect(routeFor('someone@gmail.com', 'capture')).toBe('capture');
});
