import { jest } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { DpdDrug } from '../src/models/index.js';
import { env } from '../src/config/env.js';
import { parseMedicationSpeech } from '../src/services/voiceEntry.js';
import { startDb, stopDb, clearDb, makeUser, auth } from './setup.js';

// "Describe it by voice": what Whisper hears becomes form fields only when
// the words clearly say so; anything unclear is left for the person.

const parse = (s) => parseMedicationSpeech(s).fields;

describe('parsing what someone said', () => {
  test('the example from the brief', () => {
    expect(parse('I want to add ABC medicine for 10:00 a.m. daily and I have 30 on hand and each dose has 2')).toEqual({
      name: 'Abc',
      scheduleType: 'scheduled',
      times: ['10:00'],
      quantityOnHand: 30,
      unitsPerDose: 2,
    });
  });

  test('strength, two times, words for numbers, refill reminder', () => {
    expect(parse('Add metformin 500 milligrams at 8 a.m. and 8 p.m. every day. I have sixty tablets left, take one tablet. Remind me when I have ten left.')).toEqual({
      name: 'Metformin',
      strength: '500 mg',
      scheduleType: 'scheduled',
      times: ['08:00', '20:00'],
      quantityOnHand: 60,
      unitsPerDose: 1,
      refillThreshold: 10,
    });
  });

  test('"in the morning" / "at night", noon, 24-hour times, and weekdays', () => {
    expect(parse('New medication vitamin D 1000 units at 7 in the morning and 9 at night on Mondays and Thursdays')).toMatchObject({
      name: 'Vitamin D',
      strength: '1000 units',
      times: ['07:00', '21:00'],
      daysOfWeek: [1, 4],
    });
    expect(parse('add aspirin at noon on weekdays')).toMatchObject({ times: ['12:00'], daysOfWeek: [1, 2, 3, 4, 5] });
    expect(parse('add warfarin 5 mg at 18:30')).toMatchObject({ name: 'Warfarin', strength: '5 mg', times: ['18:30'] });
  });

  test('as needed: no times', () => {
    expect(parse('add salbutamol inhaler as needed, two puffs at a time')).toEqual({
      name: 'Salbutamol Inhaler',
      scheduleType: 'prn',
      unitsPerDose: 2,
    });
  });

  test('never guesses: no AM/PM, or "twice a day" without times, is left for the person', () => {
    const noAmPm = parseMedicationSpeech('add lisinopril at 8 every day');
    expect(noAmPm.fields.times).toBeUndefined();
    expect(noAmPm.missing).toContain('Whether the time is AM or PM');
    const twice = parseMedicationSpeech('add metformin twice a day');
    expect(twice.fields.times).toBeUndefined();
    expect(twice.missing).toContain('The times of day');
    const noName = parseMedicationSpeech('at 9 am every day');
    expect(noName.fields.name).toBeUndefined();
    expect(noName.missing[0]).toBe('The medication name');
  });

  test('the summary lists what was understood', () => {
    expect(parseMedicationSpeech('add metformin 500 mg at 8 am daily, I have 30, 2 per dose').understood).toEqual([
      'Medication: Metformin (pick it from the list)',
      'Strength: 500 mg',
      'Time: 08:00, every day',
      'On hand: 30',
      'Per dose: 2',
    ]);
  });
});

describe('POST /api/drugs/describe', () => {
  const app = createApp();
  beforeAll(startDb);
  afterAll(stopDb);
  afterEach(async () => {
    jest.restoreAllMocks();
    env.groqApiKey = '';
    await clearDb();
  });

  test('returns the fields and real Health Canada matches for the name, never a saved medication', async () => {
    env.groqApiKey = 'test-key';
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'Add metformin 500 mg at 8 am daily. I have 30 on hand, 2 per dose.' }),
    });
    await DpdDrug.create({ drugCode: 1, brandName: 'METFORMIN', din: '02223562', ingredients: [{ name: 'METFORMIN HYDROCHLORIDE' }] });
    const patient = await makeUser();
    const res = await request(app)
      .post('/api/drugs/describe')
      .set(auth(patient.token))
      .attach('audio', Buffer.from('fake audio'), { filename: 'speech.webm', contentType: 'audio/webm' })
      .expect(200);
    expect(res.body.fields).toMatchObject({ name: 'Metformin', strength: '500 mg', times: ['08:00'], quantityOnHand: 30, unitsPerDose: 2 });
    expect(res.body.results.map((r) => r.brandName)).toEqual(['METFORMIN']);
    const sent = global.fetch.mock.calls[0][1].body;
    expect(sent.get('prompt')).toMatch(/describes a medication/);
  });

  test('voice entry off without a Groq key', async () => {
    const patient = await makeUser();
    await request(app)
      .post('/api/drugs/describe')
      .set(auth(patient.token))
      .attach('audio', Buffer.from('x'), { filename: 'speech.webm', contentType: 'audio/webm' })
      .expect(503);
  });
});
