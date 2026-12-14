import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
export type WindowConfig = {
  startHour: number;
  endHour: number;
  weekdays: number[];
  exclusionDates: string[];
  timezone: string;
};
export const defaultWindow: WindowConfig = {
  startHour: 9,
  endHour: 18,
  weekdays: [1, 2, 3, 4, 5],
  exclusionDates: [],
  timezone: 'Asia/Singapore',
};
export function inWindow(date: Date, config: Partial<WindowConfig> = {}) {
  const c = { ...defaultWindow, ...config };
  const day = Number(formatInTimeZone(date, c.timezone, 'i'));
  const hour = Number(formatInTimeZone(date, c.timezone, 'H'));
  return (
    c.weekdays.includes(day) &&
    hour >= c.startHour &&
    hour < c.endHour &&
    !c.exclusionDates.includes(formatInTimeZone(date, c.timezone, 'yyyy-MM-dd'))
  );
}
export function nextWindow(date: Date, config: Partial<WindowConfig> = {}) {
  const c = { ...defaultWindow, ...config };
  if (inWindow(date, c)) return date;
  for (let i = 0; i < 370; i++) {
    const localDate = formatInTimeZone(
      new Date(date.getTime() + i * 86400000),
      c.timezone,
      'yyyy-MM-dd',
    );
    const candidate = fromZonedTime(
      `${localDate}T${String(c.startHour).padStart(2, '0')}:00:00`,
      c.timezone,
    );
    if (candidate >= date && inWindow(candidate, c)) return candidate;
  }
  throw new Error('No calling window in the next year');
}
export function sgt(value: string | Date) {
  return formatInTimeZone(new Date(value), 'Asia/Singapore', 'dd MMM yyyy, HH:mm') + ' SGT';
}
