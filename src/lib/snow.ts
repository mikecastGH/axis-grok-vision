import type { SceneReading, SnowIceData } from "@/lib/types";
import { localDateString } from "@/lib/time";

export type Confidence = "low" | "medium" | "high";
type Lighting = "day" | "dusk_or_dawn" | "night_or_ir";

const DEPTH_MAX_IN = 48;

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function tri(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/**
 * Normalize the model's snow/ice block. Depth is daylight-only: in dusk or night/IR frames it is
 * dropped and noted, and implausible numbers are dropped rather than shown.
 */
export function cleanSnowIce(raw: unknown, lighting: Lighting | undefined): SnowIceData | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as Partial<Record<keyof SnowIceData, unknown>> & Record<string, unknown>;
  const cover = input.snow_cover as SnowIceData["snow_cover"] | undefined;
  const depth = input.est_snow_depth_in as SnowIceData["est_snow_depth_in"] | undefined;
  const ice = input.ice_risk as SnowIceData["ice_risk"] | undefined;
  const cleared = input.walkway_cleared as SnowIceData["walkway_cleared"] | undefined;
  if (!cover || !depth || !ice || !cleared) return null;

  let depthValue: number | null = typeof depth.value === "number" && Number.isFinite(depth.value) ? depth.value : null;
  let depthConfidence = depth.confidence;
  if (depthValue !== null && (depthValue < 0 || depthValue > DEPTH_MAX_IN)) depthValue = null;
  if (depthValue !== null) depthValue = Math.round(depthValue * 2) / 2;
  if (lighting && lighting !== "day") {
    depthValue = null;
    depthConfidence = "low";
  }
  if (cover.value === "none" && depthValue !== null && depthValue > 0) depthValue = null;

  return {
    snow_cover: { value: cover.value, confidence: cover.confidence },
    est_snow_depth_in: { value: depthValue, confidence: depthValue === null && depthConfidence === "high" ? "low" : depthConfidence },
    ice_risk: { value: ice.value, confidence: ice.confidence, why: cleanText(ice.why, 160) },
    walkway_cleared: { value: tri(cleared.value), confidence: cleared.confidence },
    plow_or_shovel_seen: tri(input.plow_or_shovel_seen),
    shovel_needed: input.shovel_needed === true,
    ...(lighting ? { lighting } : {}),
  };
}

/** A shovel/ice to-do for the yard report, or null when nothing is warranted. */
export function snowTodo(snow: SnowIceData | null | undefined): { text: string; confidence: Confidence } | null {
  if (!snow) return null;
  const level = weakest(snow.snow_cover.confidence, snow.ice_risk.confidence);
  if (snow.ice_risk.value === "likely") {
    return { text: "Check the steps and walkway for ice and treat them if slippery.", confidence: snow.ice_risk.confidence };
  }
  if (snow.shovel_needed) {
    return { text: "Shovel or clear the snow on the steps and walkway.", confidence: level };
  }
  if (snow.ice_risk.value === "possible" && snow.ice_risk.confidence !== "low") {
    return { text: "Ice on the steps or walkway is possible. Take a look before anyone uses them.", confidence: snow.ice_risk.confidence };
  }
  return null;
}

function weakest(a: Confidence, b: Confidence): Confidence {
  const order = { low: 0, medium: 1, high: 2 } as const;
  return order[a] <= order[b] ? a : b;
}

export function mentionsSnowChore(text: string): boolean {
  return /\b(shovel|snow|ice|icy|salt|sand|de-?ice)\b/i.test(text);
}

export const SNOW_ROWS = ["snow_cover", "ice_risk", "depth"] as const;
export type SnowRow = (typeof SNOW_ROWS)[number];
export const SNOW_ROW_LABEL: Record<SnowRow, string> = { snow_cover: "Cover", ice_risk: "Ice", depth: "Depth" };

export type SnowCell = { label: string; title: string; tone: "good" | "mid" | "bad" | "plain" };
export type SnowDay = { key: string; label: string; cells: Record<SnowRow, SnowCell | null> };
export type SnowLog = {
  current: { data: SnowIceData; observedAt: string } | null;
  days: SnowDay[];
  readings: number;
};

const COVER_SHORT: Record<string, string> = { none: "None", trace: "Trace", partial: "Part", full: "Full" };
const ICE_SHORT: Record<string, string> = { none: "None", possible: "Poss", likely: "Likely" };

function weekday(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(date);
}

/** Newest reading of each day wins for the snow grid, so the grid shows how the day ended up. */
export function buildSnowLog(readings: SceneReading[], timeZone: string, now = new Date(), dayCount = 7): SnowLog {
  const withSnow = readings
    .filter((reading) => reading.data.snow_ice)
    .sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  const days: SnowDay[] = [];
  for (let i = dayCount - 1; i >= 0; i -= 1) {
    const at = new Date(now.getTime() - i * 86_400_000);
    const key = localDateString(at, timeZone);
    const inDay = withSnow.filter((reading) => localDateString(new Date(reading.observedAt), timeZone) === key);
    const newest = inDay.length ? inDay[inDay.length - 1].data.snow_ice! : null;
    days.push({ key, label: weekday(at, timeZone), cells: newest ? cellsFor(newest) : { snow_cover: null, ice_risk: null, depth: null } });
  }
  const latest = withSnow.length ? withSnow[withSnow.length - 1] : null;
  return {
    current: latest ? { data: latest.data.snow_ice!, observedAt: latest.observedAt } : null,
    days,
    readings: withSnow.length,
  };
}

function cellsFor(snow: SnowIceData): Record<SnowRow, SnowCell> {
  const cover = snow.snow_cover;
  const ice = snow.ice_risk;
  const depth = snow.est_snow_depth_in;
  return {
    snow_cover: {
      label: COVER_SHORT[cover.value] ?? cover.value,
      title: `Snow cover: ${cover.value} (${cover.confidence} confidence)`,
      tone: cover.value === "none" ? "good" : cover.value === "full" ? "bad" : "mid",
    },
    ice_risk: {
      label: ICE_SHORT[ice.value] ?? ice.value,
      title: `Ice risk: ${ice.value}${ice.why ? ` (${ice.why})` : ""}`,
      tone: ice.value === "none" ? "good" : ice.value === "likely" ? "bad" : "mid",
    },
    depth:
      depth.value === null
        ? { label: "?", title: "Snow depth could not be estimated from this frame", tone: "plain" }
        : { label: `${depth.value}"`, title: `Estimated snow depth about ${depth.value} in (${depth.confidence} confidence)`, tone: "plain" },
  };
}
