import { describe, expect, it } from 'vitest';
import {
  clockToMinute,
  dateAndHourOf,
  dateOfDayNumber,
  dayNumberOf,
  hourNumberOf,
  intervalSpan,
  stopEndMinute,
  stopStartMinute,
  weekdayOfDayNumber,
} from '../../src/plans/time.js';

// City dates and clock times of Asia/Ho_Chi_Minh (UTC+7). The helpers use `Date.UTC` only as a
// calendar, so these assertions do not depend on the time zone of the machine that runs them.

describe('dayNumberOf', () => {
  it('counts days from 1970-01-01 and reads them back', () => {
    expect(dayNumberOf('1970-01-01')).toBe(0);
    expect(dayNumberOf('1970-01-02')).toBe(1);
    expect(dateOfDayNumber(dayNumberOf('2026-12-07'))).toBe('2026-12-07');
    expect(dayNumberOf('2026-03-01') - dayNumberOf('2026-02-28')).toBe(1);
    expect(dayNumberOf('2024-03-01') - dayNumberOf('2024-02-28')).toBe(2); // leap day
  });

  it.each(['2026-02-29', '2026-13-01', '2026-00-10', '2026-12-00', '2026-12-32', '7-12-2026'])(
    'refuses %s',
    (date) => {
      expect(() => dayNumberOf(date)).toThrow(/not a date/);
    },
  );
});

describe('weekdayOfDayNumber', () => {
  it('puts Monday first, as the dataset writes the days', () => {
    expect(weekdayOfDayNumber(dayNumberOf('1970-01-01'))).toBe('thu');
    expect(weekdayOfDayNumber(dayNumberOf('2026-12-07'))).toBe('mon');
    expect(weekdayOfDayNumber(dayNumberOf('2026-12-13'))).toBe('sun');
  });
});

describe('clockToMinute', () => {
  it('reads a clock time, and 24:00 as the close of a day', () => {
    expect(clockToMinute('00:00')).toBe(0);
    expect(clockToMinute('09:05')).toBe(545);
    expect(clockToMinute('23:59')).toBe(1439);
    expect(clockToMinute('24:00')).toBe(1440);
  });

  it.each(['7:30', '07:60', '24:01', '25:00', ''])('refuses %s', (clock) => {
    expect(() => clockToMinute(clock)).toThrow(/not a clock time/);
  });
});

describe('stopStartMinute and stopEndMinute', () => {
  it('puts a stop on its city day', () => {
    const day = dayNumberOf('2026-12-07');
    expect(stopStartMinute('2026-12-07', '10:00')).toBe(day * 1440 + 600);
    expect(stopEndMinute('2026-12-07', '10:00', '11:30')).toBe(day * 1440 + 690);
  });

  it('ends a stop after midnight when leave is not later than arrive', () => {
    const start = stopStartMinute('2026-12-07', '23:30');
    expect(stopEndMinute('2026-12-07', '23:30', '00:30')).toBe(start + 60);
    expect(stopEndMinute('2026-12-07', '23:30', '23:30')).toBe(start + 1440);
  });
});

describe('intervalSpan', () => {
  it('keeps a same-day interval on its day', () => {
    expect(intervalSpan(0, { open: '08:00', close: '17:00' })).toEqual({
      open: 480,
      close: 1020,
    });
  });

  it('ends an interval on the next day when its close is not later than its open', () => {
    expect(intervalSpan(0, { open: '17:00', close: '02:00' })).toEqual({
      open: 1020,
      close: 1560,
    });
  });

  it('reads a close of 24:00 as the end of the day', () => {
    expect(intervalSpan(0, { open: '00:00', close: '24:00' })).toEqual({
      open: 0,
      close: 1440,
    });
  });
});

describe('hourNumberOf and dateAndHourOf', () => {
  it('counts city hours from 1970-01-01 00:00 and reads them back', () => {
    const hour = hourNumberOf('2026-12-07', 9);
    expect(dateAndHourOf(hour)).toEqual({ date: '2026-12-07', hour: 9 });
    expect(dateAndHourOf(hour + 1)).toEqual({ date: '2026-12-07', hour: 10 });
    expect(dateAndHourOf(hourNumberOf('2026-12-07', 23) + 1)).toEqual({
      date: '2026-12-08',
      hour: 0,
    });
  });

  it.each([-1, 24, 1.5])('refuses the hour %s', (hour) => {
    expect(() => hourNumberOf('2026-12-07', hour)).toThrow(/not an hour/);
  });
});
