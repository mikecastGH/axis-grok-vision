export type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const bag = Object.fromEntries(fmt.formatToParts(date).map((part) => [part.type, part.value]));
  let hour = Number(bag.hour);
  if (hour === 24) hour = 0;
  return {
    year: Number(bag.year),
    month: Number(bag.month),
    day: Number(bag.day),
    hour,
    minute: Number(bag.minute),
  };
}

/** Convert a wall-clock time in `timeZone` to a UTC Date. */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const desired = Date.UTC(year, month - 1, day, hour, minute);
  let guess = desired;
  for (let i = 0; i < 3; i += 1) {
    const parts = zonedParts(new Date(guess), timeZone);
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    guess += desired - asUtc;
  }
  return new Date(guess);
}

export function parseClock(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

export function isNightAt(date: Date, nightStart: string, nightEnd: string, timeZone: string): boolean {
  const start = parseClock(nightStart);
  const end = parseClock(nightEnd);
  if (start === null || end === null || start === end) return false;
  const parts = zonedParts(date, timeZone);
  const minute = parts.hour * 60 + parts.minute;
  if (start < end) return minute >= start && minute < end;
  return minute >= start || minute < end;
}

export function localDateString(date: Date, timeZone: string): string {
  const parts = zonedParts(date, timeZone);
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

export function startOfLocalDay(date: Date, timeZone: string): Date {
  const parts = zonedParts(date, timeZone);
  return zonedTimeToUtc(parts.year, parts.month, parts.day, 0, 0, timeZone);
}

export function lastNightWindow(
  now: Date,
  nightStart: string,
  nightEnd: string,
  timeZone: string,
): { start: Date; end: Date } {
  const parts = zonedParts(now, timeZone);
  const endClock = parseClock(nightEnd) ?? 7 * 60;
  const startClock = parseClock(nightStart) ?? 22 * 60;
  const endHour = Math.floor(endClock / 60);
  const endMinute = endClock % 60;
  const startHour = Math.floor(startClock / 60);
  const startMinute = startClock % 60;
  const todayEnd = zonedTimeToUtc(parts.year, parts.month, parts.day, endHour, endMinute, timeZone);
  const end = todayEnd.getTime() > now.getTime() ? addLocalDays(todayEnd, -1, timeZone) : todayEnd;
  const endParts = zonedParts(end, timeZone);
  const startSameDay = zonedTimeToUtc(endParts.year, endParts.month, endParts.day, startHour, startMinute, timeZone);
  const start = startSameDay.getTime() < end.getTime() ? startSameDay : addLocalDays(startSameDay, -1, timeZone);
  return { start, end };
}

function addLocalDays(date: Date, days: number, timeZone: string): Date {
  const parts = zonedParts(date, timeZone);
  const utc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days, parts.hour, parts.minute));
  return zonedTimeToUtc(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate(), utc.getUTCHours(), utc.getUTCMinutes(), timeZone);
}

export function formatClock(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function formatWhen(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function formatDay(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date(iso));
}

export function formatClockLabel(value: string): string {
  const minutes = parseClock(value);
  if (minutes === null) return value;
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const suffix = hour >= 12 ? "PM" : "AM";
  const hour12 = hour % 12 || 12;
  return `${hour12}:${String(minute).padStart(2, "0")} ${suffix}`;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
