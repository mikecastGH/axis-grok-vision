import { authorize, ownerOnly } from "@/lib/guard";
import { json } from "@/lib/http";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { getStore } from "@/lib/store";
import { metadataOnly } from "@/lib/metadata-mode";
import { getYardState, refreshYard } from "@/lib/yard";

export const maxDuration = 60;

export async function GET(request: Request) {
  const denied = ownerOnly(await authorize(request));
  if (denied) return denied;
  const state = await getYardState(await getStore());
  return json(state);
}

export async function POST(request: Request) {
  const denied = ownerOnly(await authorize(request));
  if (denied) return denied;
  if (await metadataOnly(await getStore())) return Response.json({ status: "metadata_only", message: "Metadata-only privacy mode is on, so no camera images are taken or sent. Turn it off in Settings to use this." }, { status: 409 });
  if (!rateLimit(`yard:${clientIp(request)}`, 4, 60_000)) {
    return json({ error: "Wait a moment before refreshing again." }, 429);
  }
  const outcome = await refreshYard(await getStore(), { force: true });
  if (outcome.status === "ok") return json({ status: "ok", cached: outcome.cached, report: outcome.report });
  return json({ status: outcome.status, message: outcome.message }, outcome.status === "failed" ? 502 : 200);
}
