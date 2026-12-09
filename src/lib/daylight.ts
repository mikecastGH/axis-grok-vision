import { zonedParts, zonedTimeToUtc } from "@/lib/time";

/**
 * Rough coordinates used only to decide whether a frame was taken in daylight.
 * The defaults are the geographic center of the contiguous United States.
 * Set CAMERA_LAT and CAMERA_LON to your own approximate location for accurate sunrise and sunset.
 */
export const DEFAULT_LAT = 39.8;
export const DEFAULT_LON = -98.6;

const RAD = Math.PI / 180;
const J1970 = 2440587.5;
const J2000 = 2451545;
const DAY_MS = 86_400_000;

export type SunTimes = { sunrise: Date; sunset: Date } | null;

/** Sunrise equation. Returns null in polar day or night. `noon` should be near local solar noon of the day you want. */
export function sunTimes(noon: Date, lat: number, lon: number): SunTimes {
  const jd = noon.getTime() / DAY_MS + J1970;
  const n = Math.round(jd - J2000 - lon / 360);
  const lw = lon;
  const jStar = n - lw / 360;
  const m = (357.5291 + 0.98560028 * jStar) % 360;
  const c = 1.9148 * Math.sin(m * RAD) + 0.02 * Math.sin(2 * m * RAD) + 0.0003 * Math.sin(3 * m * RAD);
  const lambda = (m + c + 180 + 102.9372) % 360;
  const transit = J2000 + jStar + 0.0053 * Math.sin(m * RAD) - 0.0069 * Math.sin(2 * lambda * RAD);
  const sinDec = Math.sin(lambda * RAD) * Math.sin(23.4397 * RAD);
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosH = (Math.sin(-0.833 * RAD) - Math.sin(lat * RAD) * sinDec) / (Math.cos(lat * RAD) * cosDec);
  if (cosH > 1 || cosH < -1) return null;
  const h = Math.acos(cosH) / RAD;
  const toDate = (j: number) => new Date((j - J1970) * DAY_MS);
  return { sunrise: toDate(transit - h / 360), sunset: toDate(transit + h / 360) };
}

/**
 * True when the instant falls in daylight, with a margin after sunrise and before sunset
 * so dim frames and infrared switchover are left out.
 */
export function isDaylight(
  at: Date,
  timeZone: string,
  opts: { lat?: number; lon?: number; marginMinutes?: number } = {},
): boolean {
  const lat = opts.lat ?? DEFAULT_LAT;
  const lon = opts.lon ?? DEFAULT_LON;
  const margin = (opts.marginMinutes ?? 30) * 60_000;
  const local = zonedParts(at, timeZone);
  const noon = zonedTimeToUtc(local.year, local.month, local.day, 12, 0, timeZone);
  const sun = sunTimes(noon, lat, lon);
  if (!sun) return false;
  const t = at.getTime();
  return t >= sun.sunrise.getTime() + margin && t <= sun.sunset.getTime() - margin;
}

export function daylightOptions(env: NodeJS.ProcessEnv = process.env): { lat: number; lon: number } {
  const lat = env.CAMERA_LAT?.trim() ? Number(env.CAMERA_LAT) : NaN;
  const lon = env.CAMERA_LON?.trim() ? Number(env.CAMERA_LON) : NaN;
  return {
    lat: Number.isFinite(lat) && Math.abs(lat) <= 90 ? lat : DEFAULT_LAT,
    lon: Number.isFinite(lon) && Math.abs(lon) <= 180 ? lon : DEFAULT_LON,
  };
}
