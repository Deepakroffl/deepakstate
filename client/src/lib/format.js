import { DateTime } from 'luxon';

export const fmt = (value, zone = 'Asia/Kolkata') => (value ? DateTime.fromISO(value, { zone }).toFormat('d LLL yyyy, h:mm a') : '—');
export const label = (s) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replaceAll('_', ' ') : '—');
export const STAGES = ['NEW', 'ATTEMPTED', 'CONTACTED', 'QUALIFIED', 'VISIT_SCHEDULED', 'VISIT_COMPLETED', 'NEGOTIATION', 'WON', 'LOST', 'NURTURE'];
export const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH'];
export const TASK_TYPES = ['CALL', 'MESSAGE', 'EMAIL', 'SITE_VISIT', 'MEETING', 'OTHER'];

/** Value for <input type="datetime-local"> expressed in the workspace timezone. */
export const toInput = (dt, zone) => DateTime.fromJSDate(dt instanceof Date ? dt : new Date(dt), { zone }).toFormat("yyyy-MM-dd'T'HH:mm");
export const fromInput = (value, zone) => DateTime.fromISO(value, { zone }).toUTC().toISO();

export function quickTimes(zone, now = DateTime.now()) {
  const local = now.setZone(zone);
  const later = local.plus({ hours: 3 });
  const rounded = later.set({ minute: Math.ceil(later.minute / 15) * 15, second: 0, millisecond: 0 });
  return [
    ...(rounded.hasSame(local, 'day') ? [{ label: 'Later today', value: rounded }] : []),
    { label: 'Tomorrow 10:00 AM', value: local.plus({ days: 1 }).set({ hour: 10, minute: 0, second: 0, millisecond: 0 }) },
  ].map((o) => ({ label: o.label, value: o.value.toFormat("yyyy-MM-dd'T'HH:mm") }));
}

export function dueState(value, now = Date.now()) {
  if (!value) return null;
  const t = new Date(value).getTime();
  if (t < now) return 'overdue';
  return t - now < 86400_000 ? 'soon' : 'later';
}
export const waLink = (phone) => `https://wa.me/${phone.replace(/\D/g, '')}`;
