import { authorize } from "@/lib/guard";
import { getStore } from "@/lib/store";
import { toEventView } from "@/lib/view";

export async function GET(request: Request) {
  const access = await authorize(request);
  if (access instanceof Response) return access;
  const url = new URL(request.url);
  const store = await getStore();
  const events = await store.listEvents({
    since: url.searchParams.get("since") ?? undefined,
    until: url.searchParams.get("until") ?? undefined,
    aiClass: url.searchParams.get("aiClass") ?? undefined,
    source: url.searchParams.get("source") ?? undefined,
    kind: url.searchParams.get("kind") ?? undefined,
    scenario: url.searchParams.get("scenario") ?? undefined,
    limit: Number(url.searchParams.get("limit") ?? 50),
  });
  return Response.json({ events: events.map(toEventView) });
}
