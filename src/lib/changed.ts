import { localDateString } from "@/lib/time";
import type { SceneReading } from "@/lib/types";
import { humanize } from "@/lib/scene";

export type WhatChanged = {
  todayAt: string | null;
  previousAt: string | null;
  changes: string[];
  status: "ok" | "no_today" | "no_previous";
};

const LABELS: Record<string, string> = {
  sky: "Sky",
  lawn: "Lawn",
  leaves: "Fallen leaves",
  snow: "Snow on the lawn",
  walkway: "Walkway",
  plants: "Plants",
};

function usable(field: { value: string; confidence: string } | undefined): boolean {
  return Boolean(field) && field!.value !== "not_visible" && field!.confidence !== "low";
}

/** Pick the reading closest to 7 AM local for a given local date, preferring morning readings. */
function morningReading(readings: SceneReading[], date: string, timeZone: string): SceneReading | null {
  const inDay = readings.filter((r) => localDateString(new Date(r.observedAt), timeZone) === date);
  if (!inDay.length) return null;
  return [...inDay].sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt))[0];
}

/** Text-level comparison of today's morning scene reading with the previous day's. */
export function whatChanged(readings: SceneReading[], timeZone: string, now = new Date()): WhatChanged {
  const today = localDateString(now, timeZone);
  const todayReading = morningReading(readings, today, timeZone);
  if (!todayReading) return { todayAt: null, previousAt: null, changes: [], status: "no_today" };
  const earlier = readings
    .filter((r) => localDateString(new Date(r.observedAt), timeZone) < today)
    .sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt));
  if (!earlier.length) return { todayAt: todayReading.observedAt, previousAt: null, changes: [], status: "no_previous" };
  const previousDate = localDateString(new Date(earlier[0].observedAt), timeZone);
  const previous = morningReading(readings, previousDate, timeZone)!;
  const changes: string[] = [];
  for (const key of ["sky", "lawn", "leaves", "snow", "walkway", "plants"] as const) {
    const a = previous.data[key];
    const b = todayReading.data[key];
    if (!usable(a) || !usable(b) || a.value === b.value) continue;
    changes.push(`${LABELS[key]} went from ${humanize(a.value)} to ${humanize(b.value)}.`);
  }
  const snowA = previous.data.snow_ice;
  const snowB = todayReading.data.snow_ice;
  if (snowA && snowB) {
    if (snowA.snow_cover.value !== snowB.snow_cover.value) {
      changes.push(`Snow cover went from ${snowA.snow_cover.value} to ${snowB.snow_cover.value}.`);
    }
    if (snowA.ice_risk.value !== snowB.ice_risk.value) {
      changes.push(`Ice risk on the steps went from ${snowA.ice_risk.value} to ${snowB.ice_risk.value}.`);
    }
  }
  const notableBefore = previous.data.notable.trim();
  const notableNow = todayReading.data.notable.trim();
  if (notableNow && notableNow !== notableBefore) changes.push(`Noted today: ${notableNow}`);
  return { todayAt: todayReading.observedAt, previousAt: previous.observedAt, changes, status: "ok" };
}
