import Joi from 'joi';
import { DateTime } from 'luxon';

export const personName = Joi.string().trim().min(1).max(50);

// Optional date of birth, "YYYY-MM-DD": a real calendar date, not in the
// future, not before 1900. null/'' clears it.
export const dateOfBirth = Joi.string()
  .allow(null, '')
  .custom((value, helpers) => {
    if (!value) return null;
    const d = DateTime.fromISO(value, { zone: 'UTC' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !d.isValid) return helpers.error('any.invalid');
    if (d > DateTime.utc() || d.year < 1900) return helpers.error('any.invalid');
    return value;
  })
  .messages({ 'any.invalid': 'Date of birth must be a real date in the past' });
