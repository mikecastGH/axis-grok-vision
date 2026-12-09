import { authorize, ownerOnly } from "@/lib/guard";
import { getStore } from "@/lib/store";
import { parseClock } from "@/lib/time";
import type { Settings } from "@/lib/types";

export async function GET(request: Request) {
  const access = await authorize(request);
  const denied = ownerOnly(access);
  if (denied) return denied;
  const store = await getStore();
  return Response.json({ settings: await store.getSettings(), demo: (await store.getMeta()).demo });
}

export async function PATCH(request: Request) {
  const access = await authorize(request);
  const denied = ownerOnly(access);
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as Partial<Settings> | null;
  if (!body || typeof body !== "object") return Response.json({ error: "Expected settings JSON." }, { status: 400 });
  const store = await getStore();
  const current = await store.getSettings();
  const next: Settings = { ...current };
  if (typeof body.away === "boolean") next.away = body.away;
  if (typeof body.nightStart === "string" && parseClock(body.nightStart) !== null) next.nightStart = body.nightStart;
  if (typeof body.nightEnd === "string" && parseClock(body.nightEnd) !== null) next.nightEnd = body.nightEnd;
  if (typeof body.debounceMinutes === "number" && body.debounceMinutes >= 1 && body.debounceMinutes <= 180) {
    next.debounceMinutes = Math.round(body.debounceMinutes);
  }
  if (typeof body.alertEmail === "string" && body.alertEmail.length <= 200) next.alertEmail = body.alertEmail.trim();
  const saved = await store.updateSettings(next);
  return Response.json({ settings: saved });
}
