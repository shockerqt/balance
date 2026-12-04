/** Calendar helpers over `YYYY-MM-DD` ids, computed in UTC to avoid DST drift. */

const WEEKDAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const WEEKDAY_INITIALS = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
const MONTHS = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];
const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

function toDate(dateId: string): Date {
  return new Date(`${dateId}T00:00:00Z`);
}

export function addDays(dateId: string, days: number): string {
  const date = toDate(dateId);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function localDateId(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function localTime(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** Monday-first week containing `dateId`. */
export function weekOf(dateId: string): string[] {
  const offset = (toDate(dateId).getUTCDay() + 6) % 7;
  const monday = addDays(dateId, -offset);
  return Array.from({ length: 7 }, (_, index) => addDays(monday, index));
}

export function dayNumber(dateId: string): number {
  return toDate(dateId).getUTCDate();
}

export function weekdayInitial(dateId: string): string {
  return WEEKDAY_INITIALS[toDate(dateId).getUTCDay()];
}

export function longDate(dateId: string): string {
  const date = toDate(dateId);
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} de ${MONTHS[date.getUTCMonth()]}`;
}

export function dayMonth(dateId: string): string {
  const date = toDate(dateId);
  return `${date.getUTCDate()} de ${MONTHS[date.getUTCMonth()]}`;
}

export function shortDayMonth(dateId: string): string {
  const date = toDate(dateId);
  return `${date.getUTCDate()} ${MONTHS_SHORT[date.getUTCMonth()]}`;
}

export function relativeDayTitle(dateId: string, todayId: string): string {
  if (dateId === todayId) return 'Hoy';
  if (dateId === addDays(todayId, -1)) return 'Ayer';
  if (dateId === addDays(todayId, 1)) return 'Mañana';
  return dayMonth(dateId);
}
