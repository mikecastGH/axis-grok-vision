import { z } from "zod";
import type { MonitorEvent } from "@/lib/types";

export type Confidence = "low" | "medium" | "high";
export type Lighting = "day" | "dusk_or_dawn" | "night_or_ir";

const confidence = z.enum(["low", "medium", "high"]);
const tri = z.boolean().nullable();

/** Structured extras returned by the same Grok call that writes the caption (no extra model call). */
export const insightsSchema = z.object({
  lighting: z.enum(["day", "dusk_or_dawn", "night_or_ir"]).describe("day for daylight, dusk_or_dawn when dim, night_or_ir when dark or infrared"),
  package: z
    .object({
      present: tri.describe("true if a package, parcel or box left for the owner is visible, false if the usual drop spots are visible and empty, null if you cannot tell"),
      location: z.string().describe("Where the package is, e.g. 'at the entry by the door', or an empty string"),
      confidence,
    })
    .describe("Packages left at the entry, on the steps or walkway"),
  checks: z
    .object({
      exterior_lights_on: tri.describe("true if entry or exterior house lights are visibly on, false if they are visibly off, null if you cannot tell"),
      garage_door_open: tri.describe("true if a garage door is visible and open, false if visible and closed, null if no garage door is in view"),
      bins_at_curb: tri.describe("true if trash or recycling bins are visible at the curb or driveway end, false if the curb is visible with no bins, null if not visible"),
    })
    .describe("Leave-it-on checks. Only report what the frame shows."),
  health: z
    .object({
      lens_dirty: tri.describe("true if the image looks smudged, hazy from dirt, or has water spots on the lens"),
      spider_web: tri.describe("true if spider web strands are visible, often bright in infrared"),
      precipitation_on_housing: tri.describe("true if snow, rain drops or ice are on the camera housing or in front of the lens"),
      glare: tri.describe("true if glare, lens flare or a bright light washes out part of the image"),
      framing: z.enum(["same", "changed", "unknown"]).describe("Compare with the reference view in the prompt: same, changed (camera moved, tilted or zoom changed), or unknown if no reference is given"),
      note: z.string().describe("Short note about image quality problems, or an empty string"),
    })
    .describe("Camera health"),
  animals: z
    .array(
      z.object({
        species: z.string().describe("Best guess of the animal, e.g. 'deer', 'squirrel', 'bird', 'cat', or 'unknown animal'"),
        confidence,
      }),
    )
    .describe("Animals visible in the frame, empty if none"),
});

export type InsightsRaw = z.infer<typeof insightsSchema>;

export type PackageSighting = { present: boolean | null; location: string; confidence: Confidence };
export type LeaveItOnChecks = {
  exterior_lights_on: boolean | null;
  /** Derived: exterior lights on while the frame is daylight. null when either is unknown or not daylight. */
  lights_on_in_daylight: boolean | null;
  garage_door_open: boolean | null;
  /** Derived: garage door open while the frame is after dark (dusk or night). */
  garage_open_after_dark: boolean | null;
  bins_at_curb: boolean | null;
};
export type CameraHealth = {
  lens_dirty: boolean | null;
  spider_web: boolean | null;
  precipitation_on_housing: boolean | null;
  glare: boolean | null;
  framing: "same" | "changed" | "unknown";
  note: string;
};
export type AnimalSighting = { species: string; confidence: Confidence };

export type FrameInsights = {
  v: 1;
  at: string;
  lighting: Lighting;
  package: PackageSighting;
  checks: LeaveItOnChecks;
  health: CameraHealth;
  animals: AnimalSighting[];
};

function triOf(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}
function confOf(value: unknown): Confidence {
  return value === "low" || value === "medium" || value === "high" ? value : "low";
}
function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

const SPECIES_MAX = 40;

/** Normalize the model output and derive daylight/after-dark checks from the lighting the model reported. */
export function cleanInsights(raw: unknown, at: string): FrameInsights | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as Partial<InsightsRaw>;
  const lighting: Lighting = input.lighting === "day" || input.lighting === "dusk_or_dawn" || input.lighting === "night_or_ir" ? input.lighting : "day";
  const pkg = (input.package ?? {}) as Partial<InsightsRaw["package"]>;
  const checks = (input.checks ?? {}) as Partial<InsightsRaw["checks"]>;
  const health = (input.health ?? {}) as Partial<InsightsRaw["health"]>;
  const lights = triOf(checks.exterior_lights_on);
  const garage = triOf(checks.garage_door_open);
  const afterDark = lighting !== "day";
  const animals: AnimalSighting[] = Array.isArray(input.animals)
    ? input.animals
        .map((animal) => ({ species: text(animal?.species, SPECIES_MAX).toLowerCase(), confidence: confOf(animal?.confidence) }))
        .filter((animal) => animal.species.length > 0)
        .slice(0, 5)
    : [];
  return {
    v: 1,
    at,
    lighting,
    package: { present: triOf(pkg.present), location: text(pkg.location, 120), confidence: confOf(pkg.confidence) },
    checks: {
      exterior_lights_on: lights,
      lights_on_in_daylight: lighting === "day" ? lights : null,
      garage_door_open: garage,
      garage_open_after_dark: afterDark ? garage : null,
      bins_at_curb: triOf(checks.bins_at_curb),
    },
    health: {
      lens_dirty: triOf(health.lens_dirty),
      spider_web: triOf(health.spider_web),
      precipitation_on_housing: triOf(health.precipitation_on_housing),
      glare: triOf(health.glare),
      framing: health.framing === "same" || health.framing === "changed" ? health.framing : "unknown",
      note: text(health.note, 160),
    },
    animals,
  };
}

export function eventInsights(event: Pick<MonitorEvent, "payload">): FrameInsights | null {
  const value = event.payload?.insights;
  if (!value || typeof value !== "object") return null;
  const insights = value as FrameInsights;
  return insights.v === 1 ? insights : null;
}

export const INSIGHTS_PROMPT = `Also fill in "insights" for this same frame. Only report what is actually visible; use null when something is not visible or you cannot tell, and never guess.
- lighting: day, dusk_or_dawn, or night_or_ir.
- package: whether a package is visible and where.
- checks: exterior/entry lights on, garage door open (null if no garage is in view), trash/recycling bins at the curb.
- health: lens dirty or smudged, spider web, snow/rain/ice on the housing or lens, glare, and framing compared with the reference view if one is given.
- animals: each animal visible with a species guess and confidence. Animals only; do not identify people.
REFERENCE_VIEW`;

export function insightsPrompt(reference: string | null): string {
  const ref = reference
    ? `Reference view (a description of how this fixed camera is normally framed): "${reference}". Compare the framing of this frame with it.`
    : "No reference view is stored yet, so set health.framing to unknown.";
  return INSIGHTS_PROMPT.replace("REFERENCE_VIEW", ref);
}
