import crypto from 'node:crypto';

// App-wide identifier shown on every profile: "MM-7K3P-Q9XA". Random (not
// sequential, so it reveals nothing about signup order or user count), and
// the alphabet leaves out 0/O, 1/I/L and U so it can be read over the phone.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

export function generateProfileId() {
  const chars = Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]);
  return `MM-${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

export const PROFILE_ID_PATTERN = /^MM-[2-9A-HJKMNP-TV-Z]{4}-[2-9A-HJKMNP-TV-Z]{4}$/;
