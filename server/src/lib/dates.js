import { DateTime, IANAZone } from 'luxon';

export const isValidZone = (z) => IANAZone.isValidZone(z);

// Day-first formats come first: that is the Indian convention.
const FORMATS = [];
for (const d of ['d/M/yyyy', 'd-M-yyyy', 'd.M.yyyy', 'yyyy-M-d', 'yyyy/M/d', 'd MMM yyyy', 'd-MMM-yyyy', 'd MMMM yyyy', 'MMM d yyyy', 'd/M/yy', 'd-MMM-yy']) {
  for (const t of ['', ' H:mm', ' H:mm:ss', ' h:mm a', ' h:mm:ss a']) FORMATS.push(d + t);
}

/**
 * Interprets a sheet value as local time in `zone` and returns a UTC Date, or null.
 * Date objects from XLSX carry the wall-clock time in their UTC fields.
 * Strings with an explicit offset or Z keep that offset.
 */
export function parseSheetDate(value, zone = 'Asia/Kolkata') {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return DateTime.fromObject({
      year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate(),
      hour: value.getUTCHours(), minute: value.getUTCMinutes(), second: value.getUTCSeconds(),
    }, { zone }).toJSDate();
  }
  let s = String(value ?? '').trim();
  if (!s) return null;
  if (/\bIST$/i.test(s)) {
    s = s.replace(/\s*IST$/i, '');
    zone = 'Asia/Kolkata';
  }
  if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?\s?(Z|[+-]\d\d:?\d\d)$/i.test(s)) {
    const iso = DateTime.fromISO(s.replace(' ', 'T').replace(/\s(?=[Z+-])/i, ''), { setZone: true });
    return iso.isValid ? iso.toJSDate() : null;
  }
  s = s.replace(/,/g, ' ').replace(/(\d{4}-\d\d-\d\d)T/, '$1 ').replace(/\s+at\s+/i, ' ').replace(/\s+/g, ' ')
    .replace(/(\d)\s?([ap])\.?m\.?$/i, (_, d, p) => `${d} ${p.toUpperCase()}M`);
  for (const format of FORMATS) {
    const dt = DateTime.fromFormat(s, format, { zone, locale: 'en-US' });
    if (dt.isValid && dt.year >= 2000 && dt.year <= 2100) return dt.toJSDate();
  }
  return null;
}
