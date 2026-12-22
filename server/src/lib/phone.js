import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

/** Returns E.164 for a valid number (India by default), otherwise null. */
export function normalizePhone(raw, country = 'IN') {
  if (raw === undefined || raw === null) return null;
  // Spreadsheet exports often prefix numbers with p: or an apostrophe, or add a trailing ".0".
  let s = String(raw).trim().replace(/^(p:|')/i, '').replace(/\.0$/, '');
  if (!s) return null;
  const digits = s.replace(/\D/g, '');
  if (!s.startsWith('+') && digits.length === 12 && digits.startsWith('91')) s = `+${digits}`;
  const parsed = parsePhoneNumberFromString(s, country);
  return parsed?.isValid() ? parsed.number : null;
}
