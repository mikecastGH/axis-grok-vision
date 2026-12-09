import { localDateString } from "@/lib/time";
import type { SceneField, SceneReading } from "@/lib/types";

export const TREND_ROWS = ["sky", "lawn", "leaves", "snow", "plants"] as const;
export type TrendRow = (typeof TREND_ROWS)[number];

export const ROW_LABEL: Record<TrendRow, string> = {
  sky: "Sky",
  lawn: "Lawn",
  leaves: "Leaves",
  snow: "Snow",
  plants: "Plants",
};

const SHORT: Record<string, string> = {
  clear: "Clear",
  partly_cloudy: "Part",
  overcast: "Ovrc",
  rain: "Rain",
  snow: "Snow",
  fog: "Fog",
  short: "Short",
  medium: "Med",
  long: "Long",
  none: "None",
  light: "Light",
  heavy: "Heavy",
  patchy: "Patch",
  covered: "Cover",
  healthy: "Fine",
  dry_or_wilted: "Dry",
  dormant: "Dorm",
  none_visible: "None",
};

type Tone = "good" | "mid" | "bad" | "sky" | "plain";
const TONE: Record<string, Tone> = {
  clear: "sky",
  partly_cloudy: "sky",
  overcast: "plain",
  rain: "plain",
  snow: "plain",
  fog: "plain",
  short: "good",
  medium: "mid",
  long: "bad",
  none: "good",
  light: "mid",
  heavy: "bad",
  patchy: "mid",
  covered: "bad",
  healthy: "good",
  dry_or_wilted: "bad",
  dormant: "plain",
  none_visible: "plain",
};

export function humanize(value: string): string {
  return value.replace(/_/g, " ");
}
export function shortLabel(value: string): string {
  return SHORT[value] ?? humanize(value).slice(0, 5);
}
export function toneOf(value: string): Tone {
  return TONE[value] ?? "plain";
}

export type TrendCell = { value: string; confidence: SceneField["confidence"]; count: number };
export type TrendDay = { key: string; label: string; count: number; cells: Record<TrendRow, TrendCell | null> };
export type Trend = {
  days: TrendDay[];
  total: number;
  changes: string[];
  latest: SceneReading | null;
};

function usable(field: SceneField | undefined): field is SceneField {
  return Boolean(field) && field!.value !== "not_visible" && field!.confidence !== "low";
}

function weekday(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(date);
}

/** Most common usable value per day and row. Ties go to the newer reading. */
export function buildTrend(readings: SceneReading[], timeZone: string, now = new Date(), dayCount = 7): Trend {
  const sorted = [...readings].sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  const keys: { key: string; label: string }[] = [];
  for (let i = dayCount - 1; i >= 0; i -= 1) {
    const at = new Date(now.getTime() - i * 86_400_000);
    keys.push({ key: localDateString(at, timeZone), label: weekday(at, timeZone) });
  }
  const days: TrendDay[] = keys.map((day) => {
    const inDay = sorted.filter((reading) => localDateString(new Date(reading.observedAt), timeZone) === day.key);
    const cells = {} as Record<TrendRow, TrendCell | null>;
    for (const row of TREND_ROWS) {
      const tally = new Map<string, { count: number; last: number; confidence: SceneField["confidence"] }>();
      inDay.forEach((reading, index) => {
        const field = reading.data[row];
        if (!usable(field)) return;
        const entry = tally.get(field.value) ?? { count: 0, last: 0, confidence: field.confidence };
        entry.count += 1;
        entry.last = index;
        entry.confidence = field.confidence;
        tally.set(field.value, entry);
      });
      const best = [...tally.entries()].sort((a, b) => b[1].count - a[1].count || b[1].last - a[1].last)[0];
      cells[row] = best ? { value: best[0], confidence: best[1].confidence, count: best[1].count } : null;
    }
    return { key: day.key, label: day.label, count: inDay.length, cells };
  });

  const changes: string[] = [];
  const withData = (row: TrendRow) => days.filter((day) => day.cells[row]);
  const phrase: Partial<Record<TrendRow, (from: string, to: string, since: string) => string>> = {
    lawn: (from, to, since) => `Lawn went from ${humanize(from)} to ${humanize(to)} since ${since}.`,
    leaves: (from, to, since) => `Leaf cover went from ${humanize(from)} to ${humanize(to)} since ${since}.`,
    snow: (from, to, since) => `Snow on the lawn went from ${humanize(from)} to ${humanize(to)} since ${since}.`,
    plants: (from, to, since) => `Plants went from ${humanize(from)} to ${humanize(to)} since ${since}.`,
  };
  for (const row of ["lawn", "leaves", "snow", "plants"] as const) {
    const seen = withData(row);
    if (seen.length < 2) continue;
    const first = seen[0].cells[row]!;
    const last = seen[seen.length - 1].cells[row]!;
    if (first.value !== last.value) changes.push(phrase[row]!(first.value, last.value, seen[0].label));
  }
  const latest = sorted.length ? sorted[sorted.length - 1] : null;
  return { days, total: sorted.length, changes, latest };
}
