const PRIVATE_KEY =
  /face|licen[cs]e|plate|cloth|garment|apparel|upper.?color|lower.?color|audio.?level|^audio$|^pcm$|waveform|portrait/i;

const LONG_STRING = 2_000;

/**
 * Drop face, plate, clothing, and audio payloads before anything is stored.
 * Classification labels such as "human" or "glass_break" are kept.
 */
export function stripPrivate(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return cleanObject(value as Record<string, unknown>);
}

function cleanObject(input: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(input)) {
    if (PRIVATE_KEY.test(key)) continue;
    if (typeof raw === "string") {
      if (raw.length > LONG_STRING) continue;
      output[key] = raw;
      continue;
    }
    if (Array.isArray(raw)) {
      output[key] = raw
        .filter((item) => typeof item !== "string" || item.length <= LONG_STRING)
        .map((item) => (item && typeof item === "object" ? cleanObject(item as Record<string, unknown>) : item));
      continue;
    }
    if (raw && typeof raw === "object") {
      output[key] = cleanObject(raw as Record<string, unknown>);
      continue;
    }
    output[key] = raw;
  }
  return output;
}
