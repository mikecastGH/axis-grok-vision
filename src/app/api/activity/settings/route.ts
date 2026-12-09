import { authorize, ownerOnly } from "@/lib/guard";
import { json } from "@/lib/http";
import { METADATA_OFF, cleanRules, metadataEnabled, cleanZones, getPrivacyMode, getRules, getZones, lastModePublish, saveRules, saveZones, setPrivacyMode } from "@/lib/metadata-mode";
import { getStore } from "@/lib/store";

async function snapshot() {
  const store = await getStore();
  const [mode, zones, rules, publish] = await Promise.all([getPrivacyMode(store), getZones(store), getRules(store), lastModePublish(store)]);
  return { mode, zones, rules, publish };
}

export async function GET(request: Request) {
  const denied = ownerOnly(await authorize(request));
  if (denied) return denied;
  if (!metadataEnabled()) return json(METADATA_OFF, 404);
  return json(await snapshot());
}

/** Owner only. { mode?: "normal" | "metadata_only", zones?: Zone[], rules?: SnapRule[] } */
export async function PATCH(request: Request) {
  const denied = ownerOnly(await authorize(request));
  if (denied) return denied;
  if (!metadataEnabled()) return json(METADATA_OFF, 404);
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return json({ error: "Expected JSON." }, 400);
  const store = await getStore();
  if (body.zones !== undefined) {
    const zones = cleanZones(body.zones);
    if (!zones) return json({ error: "Zones: 1-12 items, each {id, name, polygon: [[x,y],...]} with 3-32 points between 0 and 1." }, 400);
    await saveZones(store, zones);
  }
  if (body.rules !== undefined) {
    const rules = cleanRules(body.rules);
    if (!rules) return json({ error: "Rules: up to 10 items, each {id, name, cls, zone, minDwellS, when, allowSnap}." }, 400);
    await saveRules(store, rules);
  }
  if (body.mode !== undefined) {
    if (body.mode !== "normal" && body.mode !== "metadata_only") return json({ error: "mode must be normal or metadata_only." }, 400);
    const current = await getPrivacyMode(store);
    if (current !== body.mode) await setPrivacyMode(store, body.mode);
  }
  return json(await snapshot());
}
