// Contact normalization. Phones are stored in E.164. Bare 10-digit numbers
// are assumed North American (+1), which fits a BC-based deployment.
export function normalizePhone(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  const digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

export function normalizeEmail(raw) {
  return raw ? String(raw).trim().toLowerCase() : null;
}

// "MM-7K3P-Q9XA" (also accepts lowercase and missing dashes)
export function normalizeProfileId(raw) {
  const compact = String(raw || '').trim().toUpperCase().replace(/[\s-]/g, '');
  const m = compact.match(/^MM([2-9A-HJKMNP-TV-Z]{4})([2-9A-HJKMNP-TV-Z]{4})$/);
  return m ? `MM-${m[1]}-${m[2]}` : null;
}

// "someone@x.com", "604-555-1234" or a Profile ID -> { kind, value } or null
export function parseContact(raw) {
  if (!raw) return null;
  const profileId = normalizeProfileId(raw);
  if (profileId) return { kind: 'profile', value: profileId };
  if (String(raw).includes('@')) return { kind: 'email', value: normalizeEmail(raw) };
  const phone = normalizePhone(raw);
  return phone ? { kind: 'phone', value: phone } : null;
}

export function maskContact({ kind, value }) {
  if (kind === 'profile') return value; // random, not personal information
  if (kind === 'email') {
    const [user, domain] = value.split('@');
    return `${user.slice(0, 2)}***@${domain}`;
  }
  return `***-***-${value.slice(-4)}`;
}
