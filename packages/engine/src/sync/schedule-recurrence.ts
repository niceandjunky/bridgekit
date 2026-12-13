// SPDX-License-Identifier: Apache-2.0
import type { SyncRecurrence } from '../contracts/sync-schedule.js';

interface ZonedDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

export function nextOccurrence(
  recurrence: SyncRecurrence,
  timeZone: string,
  after: Date,
): Date {
  if (Number.isNaN(after.getTime())) {
    throw new Error('Schedule comparison time must be a valid date');
  }

  const localAfter = zonedDateTime(after, timeZone);
  if (recurrence.type === 'hourly') {
    for (let hours = 0; hours < 56; hours += 1) {
      const localHour = addWallClockHours(localAfter, hours);
      const candidate = resolveWallClockOccurrence(
        localHour,
        localHour.hour,
        recurrence.minute,
        timeZone,
      );
      if (candidate.getTime() > after.getTime()) {
        return candidate;
      }
    }
    throw new Error(
      `Could not calculate the next hourly ${timeZone} schedule occurrence`,
    );
  }

  for (let offset = 0; offset < 8; offset += 1) {
    const localDate = addCalendarDays(
      localAfter.year,
      localAfter.month,
      localAfter.day,
      offset,
    );
    const candidate = resolveDailyOccurrence(
      localDate,
      recurrence.localTime,
      timeZone,
    );
    if (candidate.getTime() > after.getTime()) {
      return candidate;
    }
  }

  throw new Error(
    `Could not calculate the next ${timeZone} schedule occurrence`,
  );
}

export function latestOccurrenceAtOrBefore(
  recurrence: SyncRecurrence,
  timeZone: string,
  now: Date,
): Date {
  if (recurrence.type === 'hourly') {
    const localNow = zonedDateTime(now, timeZone);
    for (let hours = 0; hours > -56; hours -= 1) {
      const localHour = addWallClockHours(localNow, hours);
      const candidate = resolveWallClockOccurrence(
        localHour,
        localHour.hour,
        recurrence.minute,
        timeZone,
      );
      if (candidate.getTime() <= now.getTime()) {
        return candidate;
      }
    }
    throw new Error(`Could not find a recent hourly occurrence in ${timeZone}`);
  }

  const localNow = zonedDateTime(now, timeZone);
  for (let offset = 0; offset > -3; offset -= 1) {
    const date = addCalendarDays(
      localNow.year,
      localNow.month,
      localNow.day,
      offset,
    );
    const candidate = resolveDailyOccurrence(
      date,
      recurrence.localTime,
      timeZone,
    );
    if (candidate.getTime() <= now.getTime()) {
      return candidate;
    }
  }
  throw new Error(`Could not find a recent daily occurrence in ${timeZone}`);
}

function resolveDailyOccurrence(
  date: Pick<ZonedDateTime, 'year' | 'month' | 'day'>,
  localTime: string,
  timeZone: string,
): Date {
  const [hour, minute] = localTime.split(':').map(Number);
  return resolveWallClockOccurrence(date, hour, minute, timeZone);
}

function resolveWallClockOccurrence(
  date: Pick<ZonedDateTime, 'year' | 'month' | 'day'>,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const targetAsUtc = Date.UTC(
    date.year,
    date.month - 1,
    date.day,
    hour,
    minute,
  );
  const offsets = sampleUtcOffsetsNearTarget(timeZone, targetAsUtc);
  const exact = offsets
    .map((offset) => new Date(targetAsUtc - offset))
    .filter((candidate) => {
      const local = zonedDateTime(candidate, timeZone);
      return local.year === date.year
        && local.month === date.month
        && local.day === date.day
        && local.hour === hour
        && local.minute === minute;
    })
    .sort((left, right) => left.getTime() - right.getTime());
  if (exact[0] !== undefined) {
    return exact[0];
  }

  const start = Math.min(...offsets.map((offset) => targetAsUtc - offset));
  for (let instant = start; instant <= start + 4 * 60 * 60_000;
    instant += 60_000
  ) {
    const candidate = new Date(instant);
    const local = zonedDateTime(candidate, timeZone);
    const targetValue = hour * 60 + minute;
    const localValue = local.hour * 60 + local.minute;
    if (
      local.year === date.year
      && local.month === date.month
      && local.day === date.day
      && localValue >= targetValue
    ) {
      return candidate;
    }
  }
  throw new Error(
    `Could not resolve ${date.year}-${date.month}-${date.day} `
      + `${String(hour).padStart(2, '0')}:${String(minute)
        .padStart(2, '0')} in ${timeZone}`,
  );
}

function sampleUtcOffsetsNearTarget(
  timeZone: string,
  instant: number,
): readonly number[] {
  const offsets = new Set<number>();
  for (const shift of [-36, -12, 0, 12, 36]) {
    const sample = instant + shift * 60 * 60_000;
    offsets.add(zonedOffset(new Date(sample), timeZone));
  }
  return [...offsets];
}

function zonedOffset(date: Date, timeZone: string): number {
  const local = zonedDateTime(date, timeZone);
  return Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    local.second,
  ) - date.getTime();
}

function zonedDateTime(date: Date, timeZone: string): ZonedDateTime {
  let formatter = formatterCache.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, formatter);
  }
  const parts = Object.fromEntries(
    formatter.formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

function addCalendarDays(
  year: number,
  month: number,
  day: number,
  days: number,
): Pick<ZonedDateTime, 'year' | 'month' | 'day'> {
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function addWallClockHours(
  date: ZonedDateTime,
  hours: number,
): Pick<ZonedDateTime, 'year' | 'month' | 'day' | 'hour'> {
  const shifted = new Date(Date.UTC(
    date.year,
    date.month - 1,
    date.day,
    date.hour + hours,
  ));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
  };
}
