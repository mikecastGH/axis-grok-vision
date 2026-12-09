import { cronAuthorized } from "@/lib/auth";
import { getStore } from "@/lib/store";
import { buildMorningStory } from "@/lib/story";
import { autoYardReport, recentSnapshots } from "@/lib/yard";
import { loadFacts, refreshSummaries } from "@/lib/activity";
import { metadataOnly } from "@/lib/metadata-mode";

export const maxDuration = 60;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) return Response.json({ error: "Unauthorized." }, { status: 401 });
  const force = new URL(request.url).searchParams.get("force") === "1";
  const store = await getStore();
  const result = await buildMorningStory(store, new Date(), { force });
  // Daily Morning Yard Report: make sure today's report exists even if no upload landed in the window.
  let yard: string = "skipped";
  const noImages = await metadataOnly(store);
  try {
    if (noImages) throw new Error("metadata_only");
    const frames = await recentSnapshots(store, new Date());
    if (frames[0]) {
      await autoYardReport(store, frames[0].id);
      yard = "checked";
    } else {
      yard = "no_daylight_frame";
    }
  } catch (error) {
    yard = noImages && error instanceof Error && error.message === "metadata_only" ? "metadata_only" : "failed";
  }
  // Yesterday's activity summary (text only), only when the camera sent tracks.
  let activity = "none";
  try {
    const facts = await loadFacts(store, new Date(), 1);
    if (facts.total > 0) {
      const [summary] = await refreshSummaries(store, ["daily"], new Date(), 1);
      activity = summary.source;
    }
  } catch {
    activity = "failed";
  }
  if (!result.story) return Response.json({ ok: true, yard, activity, skipped: result.skipped ?? "Not time yet." });
  return Response.json({
    ok: true,
    yard,
    activity,
    id: result.story.id,
    title: result.story.title,
    emailStatus: result.story.emailStatus,
    frames: result.story.frameEventIds.length,
  });
}
