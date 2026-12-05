import { WEEKDAYS, type Weekday } from '../places/catalog.js';
import type { Interval } from '../places/place.js';

// City time is Asia/Ho_Chi_Minh (UTC+7) all year (CLAUDE.md). A date here is a calendar day in
// the city, and a clock time is a minute of that day. The plan validator works on whole minutes
// counted from 1970-01-01 in city time, so a stop that crosses midnight is just a larger number.
// Nothing in this module reads the machine time zone: `Date.UTC` is used only as a calendar.

export const MINUTES_PER_DAY = 24 * 60;
const MINUTES_PER_HOUR = 60;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** The number of the city day, where 1970-01-01 is day 0. Throws on a date that does not exist. */
export function dayNumberOf(date: string): number {
  const match = DATE_PATTERN.exec(date);
  if (match === null) throw new Error(`not a date: ${date}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const instant = Date.UTC(year, month - 1, day);
  const checked = new Date(instant);
  if (
    checked.getUTCFullYear() !== year ||
    checked.getUTCMonth() !== month - 1 ||
    checked.getUTCDate() !== day
  ) {
    throw new Error(`not a date: ${date}`);
  }
  return instant / MS_PER_DAY;
}

/** The inverse of `dayNumberOf`, in `YYYY-MM-DD`. */
export function dateOfDayNumber(day: number): string {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

/** The weekday of a city day, with Monday first as the dataset writes it. */
export function weekdayOfDayNumber(day: number): Weekday {
  const index = (((day + 3) % WEEKDAYS.length) + WEEKDAYS.length) % WEEKDAYS.length;
  const weekday = WEEKDAYS[index];
  if (weekday === undefined) throw new Error(`no weekday at index ${index}`);
  return weekday;
}

/** Minutes since 00:00. `24:00` is the close of an opening interval, never a plan time. */
export function clockToMinute(clock: string): number {
  if (clock === '24:00') return MINUTES_PER_DAY;
  const match = CLOCK_PATTERN.exec(clock);
  if (match === null) throw new Error(`not a clock time: ${clock}`);
  return Number(match[1]) * MINUTES_PER_HOUR + Number(match[2]);
}

/** The first minute of a stop, counted from 1970-01-01 in city time. */
export function stopStartMinute(date: string, arrive: string): number {
  return dayNumberOf(date) * MINUTES_PER_DAY + clockToMinute(arrive);
}

/**
 * The minute a stop ends. A `leave` that is not later than `arrive` ends on the next day, the same
 * way the contract reads an equal or earlier close time of an opening interval.
 */
export function stopEndMinute(date: string, arrive: string, leave: string): number {
  const start = stopStartMinute(date, arrive);
  const end = dayNumberOf(date) * MINUTES_PER_DAY + clockToMinute(leave);
  return end <= start ? end + MINUTES_PER_DAY : end;
}

/** An opening interval as absolute minutes. A close at or before the open ends on the next day. */
export function intervalSpan(day: number, interval: Interval): { open: number; close: number } {
  const openMinute = clockToMinute(interval.open);
  const closeMinute = clockToMinute(interval.close);
  const open = day * MINUTES_PER_DAY + openMinute;
  const close =
    day * MINUTES_PER_DAY + closeMinute + (closeMinute <= openMinute ? MINUTES_PER_DAY : 0);
  return { open, close };
}

/** The index of a city-time hour, counted from 1970-01-01 00:00. */
export function hourNumberOf(date: string, hour: number): number {
  if (!Number.isInteger(hour) || hour < 0 || hour >= 24) {
    throw new Error(`not an hour of the day: ${hour}`);
  }
  return dayNumberOf(date) * 24 + hour;
}

/** The city date and hour of an absolute hour index. */
export function dateAndHourOf(hour: number): { date: string; hour: number } {
  const day = Math.floor(hour / 24);
  return { date: dateOfDayNumber(day), hour: hour - day * 24 };
}
