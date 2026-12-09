import { cronAuthorized } from "@/lib/auth";
import { getStore } from "@/lib/store";
import { buildMorningStory } from "@/lib/story";
import { autoYardReport, recentSnapshots } from "@/lib/yard";

export const maxDuration = 60;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) return Response.json({ error: "Unauthorized." }, { status: 401 });
  const force = new URL(request.url).searchParams.get("force") === "1";
  const store = await getStore();
  const result = await buildMorningStory(store, new Date(), { force });
  // Daily Morning Yard Report: make sure today's report exists even if no upload landed in the window.
  let yard: string = "skipped";
  try {
    const frames = await recentSnapshots(store, new Date());
    if (frames[0]) {
      await autoYardReport(store, frames[0].id);
      yard = "checked";
    } else {
      yard = "no_daylight_frame";
    }
  } catch {
    yard = "failed";
  }
  if (!result.story) return Response.json({ ok: true, yard, skipped: result.skipped ?? "Not time yet." });
  return Response.json({
    ok: true,
    yard,
    id: result.story.id,
    title: result.story.title,
    emailStatus: result.story.emailStatus,
    frames: result.story.frameEventIds.length,
  });
}
