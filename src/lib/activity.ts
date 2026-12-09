import { generateText } from "ai";
import { describeError, zdrProviderOptions } from "@/lib/ai";
import { aiConfigured, readConfig } from "@/lib/config";
import { getPrivacyMode, getRejects, getZones, type PrivacyMode } from "@/lib/metadata-mode";
import { formatClock, isNightAt, localDateString, startOfLocalDay, zonedParts } from "@/lib/time";
import { describeTrack } from "@/lib/tracks";
import type { SceneHourly, SceneTrack, SceneTrackClass, Settings, Store } from "@/lib/types";

export const CLASSES: SceneTrackClass[] = ["person", "vehicle", "bike"];
export type SummaryKind = "daily" | "pattern" | "unusual";
export const SUMMARY_KINDS: SummaryKind[] = ["daily", "pattern", "unusual"];

type Counts = Record<SceneTrackClass, number>;
const zero = (): Counts => ({ person: 0, vehicle: 0, bike: 0 });

export type ActivityFacts = {
  localDate: string;
  counts: Counts;
  total: number;
  hours: { hour: number; counts: Counts }[];
  busiest: { hour: number; count: number } | null;
  weekAvg: Counts & { days: number };
  weekBusiestHour: { hour: number; avg: number } | null;
  longest: { text: string; at: string; dwellS: number } | null;
  unusual: string[];
  samples: { at: string; text: string }[];
};

export type Summary = { kind: SummaryKind; text: string; source: "grok" | "built-in"; at: string; localDate: string };

export type ActivityState = {
  mode: PrivacyMode;
  rejects: { count: number; last: string; reason: string } | null;
  facts: ActivityFacts;
  recent: { id: string; at: string; text: string; ruleHits: string[] }[];
  summaries: Record<SummaryKind, Summary>;
  /** Yesterday's daily summary written by the morning job, if any. */
  yesterday: Summary | null;
  lastTrackAt: string | null;
};

export function hourLabel(hour: number): string {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h} ${hour < 12 ? "AM" : "PM"}`;
}

function localHour(iso: string, timeZone: string): number {
  return zonedParts(new Date(iso), timeZone).hour;
}

/** Facts for one local day from its tracks plus the 7 days before it (hourly buckets, zone "all"). */
export function buildFacts(dayTracks: SceneTrack[], weekHourly: SceneHourly[], settings: Pick<Settings, "timezone" | "nightStart" | "nightEnd">, day: Date, zoneNames: Record<string, string> = {}): ActivityFacts {
  const tz = settings.timezone;
  const counts = zero();
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, counts: zero() }));
  for (const track of dayTracks) {
    counts[track.cls] += 1;
    hours[localHour(track.startAt, tz)].counts[track.cls] += 1;
  }
  const total = counts.person + counts.vehicle + counts.bike;
  const hourTotals = hours.map((h) => h.counts.person + h.counts.vehicle + h.counts.bike);
  const max = Math.max(0, ...hourTotals);
  const busiest = max > 0 ? { hour: hourTotals.indexOf(max), count: max } : null;

  // Previous 7 local days, from hourly buckets.
  const all = weekHourly.filter((row) => row.zone === "all");
  const perDayHour = new Map<string, number>();
  const weekCounts = zero();
  const days = new Set<string>();
  const byHour = Array.from({ length: 24 }, () => 0);
  for (const row of all) {
    const date = localDateString(new Date(row.hourStart), tz);
    days.add(date);
    weekCounts[row.cls] += row.count;
    const hour = localHour(row.hourStart, tz);
    byHour[hour] += row.count;
    perDayHour.set(`${date}|${hour}`, (perDayHour.get(`${date}|${hour}`) ?? 0) + row.count);
  }
  const dayCount = Math.max(1, days.size);
  const weekAvg = { person: round1(weekCounts.person / dayCount), vehicle: round1(weekCounts.vehicle / dayCount), bike: round1(weekCounts.bike / dayCount), days: days.size };
  const weekMax = Math.max(0, ...byHour);
  const weekBusiestHour = weekMax > 0 ? { hour: byHour.indexOf(weekMax), avg: round1(weekMax / dayCount) } : null;

  const longestTrack = [...dayTracks].sort((a, b) => b.dwellS - a.dwellS)[0];
  const longest = longestTrack ? { text: describeTrack(longestTrack, zoneNames), at: longestTrack.startAt, dwellS: longestTrack.dwellS } : null;

  const unusual: string[] = [];
  if (days.size >= 3) {
    for (let hour = 0; hour < 24; hour += 1) {
      const series = [...days].map((d) => perDayHour.get(`${d}|${hour}`) ?? 0);
      const mean = series.reduce((a, b) => a + b, 0) / series.length;
      const sd = Math.sqrt(series.reduce((a, b) => a + (b - mean) ** 2, 0) / series.length);
      if (hourTotals[hour] >= 3 && hourTotals[hour] > mean + 2 * Math.max(sd, 1)) {
        unusual.push(`${hourLabel(hour)} was busier than usual: ${hourTotals[hour]} objects vs about ${round1(mean)} on recent days.`);
      }
    }
  }
  for (const track of dayTracks) {
    if (track.dwellS >= 180) unusual.push(`Long stay at ${formatClock(track.startAt, tz)}: ${describeTrack(track, zoneNames)}.`);
    else if (track.cls === "person" && isNightAt(new Date(track.startAt), settings.nightStart, settings.nightEnd, tz)) {
      unusual.push(`Person at night, ${formatClock(track.startAt, tz)}: ${describeTrack(track, zoneNames)}.`);
    }
  }
  const samples = [...dayTracks]
    .sort((a, b) => b.dwellS - a.dwellS)
    .slice(0, 20)
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))
    .map((track) => ({ at: formatClock(track.startAt, tz), text: describeTrack(track, zoneNames) }));
  return { localDate: localDateString(day, tz), counts, total, hours, busiest, weekAvg, weekBusiestHour, longest, unusual: unusual.slice(0, 10), samples };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
function countsText(c: Counts): string {
  const people = c.person === 1 ? "1 person" : `${c.person} people`;
  return `${people}, ${plural(c.vehicle, "vehicle")}, ${plural(c.bike, "bike")}`;
}

/** Built-in text, used when Grok is off or fails. */
export function builtInSummary(kind: SummaryKind, facts: ActivityFacts, timeZone: string): string {
  if (kind === "daily") {
    if (facts.total === 0) return "No people, vehicles or bikes tracked yet today.";
    const busy = facts.busiest ? ` Busiest hour: ${hourLabel(facts.busiest.hour)} (${facts.busiest.count}).` : "";
    const longest = facts.longest ? ` Longest stay: ${facts.longest.text} at ${formatClock(facts.longest.at, timeZone)}.` : "";
    return `Today so far: ${countsText(facts.counts)}.${busy}${longest}`;
  }
  if (kind === "pattern") {
    if (facts.weekAvg.days === 0) return "Not enough history yet for a 7-day pattern.";
    const avgTotal = round1(facts.weekAvg.person + facts.weekAvg.vehicle + facts.weekAvg.bike);
    const busy = facts.weekBusiestHour ? ` Usually busiest around ${hourLabel(facts.weekBusiestHour.hour)}.` : "";
    return `Over the last ${facts.weekAvg.days} day${facts.weekAvg.days === 1 ? "" : "s"}: about ${avgTotal} objects a day (${facts.weekAvg.person} people, ${facts.weekAvg.vehicle} vehicles, ${facts.weekAvg.bike} bikes).${busy} Today: ${facts.total}.`;
  }
  return facts.unusual.length ? facts.unusual.slice(0, 4).join(" ") : "Nothing unusual so far today.";
}

const PROMPTS: Record<SummaryKind, string> = {
  daily: "Write a two-sentence summary of today's activity at the owner's yard and driveway.",
  pattern: "In two sentences, compare today with the last 7 days (volume, busiest times) for the owner.",
  unusual: "In one to three short sentences, say whether anything stands out as unusual today. If nothing does, say so plainly.",
};

/**
 * Text-only Grok call. Input is counts and short descriptions from the camera's own analytics,
 * never images or plates. Falls back to the built-in text on any failure.
 */
export async function generateSummary(kind: SummaryKind, facts: ActivityFacts, timeZone: string, generate: typeof generateText = generateText): Promise<Summary> {
  const at = new Date().toISOString();
  const fallback: Summary = { kind, text: builtInSummary(kind, facts, timeZone), source: "built-in", at, localDate: facts.localDate };
  if (!aiConfigured() || facts.total === 0) return fallback;
  const input = {
    date: facts.localDate,
    counts: facts.counts,
    by_hour: facts.hours.filter((h) => h.counts.person + h.counts.vehicle + h.counts.bike > 0).map((h) => ({ hour: hourLabel(h.hour), ...h.counts })),
    busiest_hour: facts.busiest ? { hour: hourLabel(facts.busiest.hour), count: facts.busiest.count } : null,
    last_7_days_avg_per_day: facts.weekAvg,
    usual_busiest_hour: facts.weekBusiestHour ? hourLabel(facts.weekBusiestHour.hour) : null,
    flagged_by_rules: facts.unusual,
    examples: facts.samples,
  };
  try {
    const result = await generate({
      model: readConfig().aiModel,
      maxRetries: 0,
      providerOptions: zdrProviderOptions,
      prompt: `${PROMPTS[kind]}\nUse only these facts from the camera's on-device analytics (text metadata; there are no images). Describe what was seen; never identify anyone or guess who a person is, and never mention license plates. Plain calm English, no lists.\n\n${JSON.stringify(input)}`,
    });
    const text = result.text.trim().slice(0, 800);
    return text ? { kind, text, source: "grok", at, localDate: facts.localDate } : fallback;
  } catch (error) {
    console.error(JSON.stringify({ msg: "activity_summary_failed", kind, error: describeError(error) }));
    return fallback;
  }
}

const KV_SUMMARY = (kind: SummaryKind) => `activity:summary:${kind}`;

async function readSummary(store: Store, kind: SummaryKind, localDate?: string): Promise<Summary | null> {
  const raw = await store.getKv(localDate ? `${KV_SUMMARY(kind)}:${localDate}` : KV_SUMMARY(kind)).catch(() => null);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Summary;
  } catch {
    return null;
  }
}

export async function loadFacts(store: Store, now = new Date(), dayOffset = 0): Promise<ActivityFacts> {
  const settings = await store.getSettings();
  const deviceId = readConfig().deviceId;
  const todayStart = startOfLocalDay(now, settings.timezone);
  const dayStart = startOfLocalDay(new Date(todayStart.getTime() - dayOffset * 86_400_000 + 3_600_000), settings.timezone);
  const dayEnd = dayOffset === 0 ? new Date(now.getTime() + 1) : startOfLocalDay(new Date(dayStart.getTime() + 26 * 3_600_000), settings.timezone);
  const weekStart = new Date(dayStart.getTime() - 7 * 86_400_000);
  const [tracks, hourly, zones] = await Promise.all([
    store.listSceneTracks(deviceId, dayStart.toISOString(), dayEnd.toISOString()),
    store.listSceneHourly(deviceId, weekStart.toISOString()),
    getZones(store),
  ]);
  const week = hourly.filter((row) => Date.parse(row.hourStart) < dayStart.getTime());
  return buildFacts(tracks, week, settings, dayStart, Object.fromEntries(zones.map((z) => [z.id, z.name])));
}

/** Refresh the cached summaries (owner button, or the morning cron for yesterday's daily). */
export async function refreshSummaries(store: Store, kinds: SummaryKind[], now = new Date(), dayOffset = 0): Promise<Summary[]> {
  const settings = await store.getSettings();
  const facts = await loadFacts(store, now, dayOffset);
  const out: Summary[] = [];
  for (const kind of kinds) {
    const summary = await generateSummary(kind, facts, settings.timezone);
    await store.setKv(dayOffset === 0 ? KV_SUMMARY(kind) : `${KV_SUMMARY(kind)}:${facts.localDate}`, JSON.stringify(summary));
    out.push(summary);
  }
  return out;
}

export async function getActivityState(store: Store, now = new Date()): Promise<ActivityState> {
  const settings = await store.getSettings();
  const deviceId = readConfig().deviceId;
  const [facts, mode, rejects, zones] = await Promise.all([loadFacts(store, now), getPrivacyMode(store), getRejects(store), getZones(store)]);
  const names = Object.fromEntries(zones.map((z) => [z.id, z.name]));
  const recentTracks = await store.listSceneTracks(deviceId, new Date(now.getTime() - 2 * 86_400_000).toISOString());
  const recent = recentTracks.slice(-5).reverse().map((t) => ({ id: t.id, at: t.startAt, text: describeTrack(t, names), ruleHits: t.ruleHits }));
  const summaries = {} as Record<SummaryKind, Summary>;
  for (const kind of SUMMARY_KINDS) {
    const cached = await readSummary(store, kind);
    summaries[kind] = cached && cached.localDate === facts.localDate
      ? cached
      : { kind, text: builtInSummary(kind, facts, settings.timezone), source: "built-in", at: now.toISOString(), localDate: facts.localDate };
  }
  const yesterdayDate = localDateString(new Date(startOfLocalDay(now, settings.timezone).getTime() - 12 * 3_600_000), settings.timezone);
  const yesterday = await readSummary(store, "daily", yesterdayDate);
  return { mode, rejects, facts, recent, summaries, yesterday, lastTrackAt: recentTracks.length ? recentTracks[recentTracks.length - 1].startAt : null };
}
