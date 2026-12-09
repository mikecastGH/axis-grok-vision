import { refreshSummaries, SUMMARY_KINDS, type SummaryKind } from "@/lib/activity";
import { authorize, ownerOnly } from "@/lib/guard";
import { json } from "@/lib/http";
import { METADATA_OFF, metadataEnabled } from "@/lib/metadata-mode";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { getStore } from "@/lib/store";

export const maxDuration = 60;

/** Owner only. Text-only Grok summaries (daily, 7-day pattern, unusual); built-in text if the call fails. */
export async function POST(request: Request) {
  const denied = ownerOnly(await authorize(request));
  if (denied) return denied;
  if (!metadataEnabled()) return json(METADATA_OFF, 404);
  if (!rateLimit(`activity-summary:${clientIp(request)}`, 4, 60_000)) return json({ error: "Wait a moment before asking again." }, 429);
  const body = (await request.json().catch(() => ({}))) as { kinds?: unknown };
  const kinds = Array.isArray(body.kinds) ? (body.kinds.filter((k) => SUMMARY_KINDS.includes(k as SummaryKind)) as SummaryKind[]) : SUMMARY_KINDS;
  const summaries = await refreshSummaries(await getStore(), kinds.length ? kinds : SUMMARY_KINDS);
  return json({ summaries });
}
