import { authorize } from "@/lib/guard";
import { getStore } from "@/lib/store";
import { toStoryView } from "@/lib/view";

export async function GET(request: Request) {
  const access = await authorize(request);
  if (access instanceof Response) return access;
  const store = await getStore();
  const stories = await store.listStories(14);
  const events = await store.listEvents({ limit: 200 });
  return Response.json({ stories: stories.map((story) => toStoryView(story, events)) });
}
