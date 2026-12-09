import { connection } from "next/server";
import { Suspense } from "react";
import { Frame } from "@/components/ui";
import { getStore } from "@/lib/store";
import { toStoryView } from "@/lib/view";

export default function Page() {
  return (
    <Suspense fallback={<p className="px-4 py-8 text-sm text-muted">Loading the story…</p>}>
      <StoryPage />
    </Suspense>
  );
}

async function StoryPage() {
  await connection();
  const store = await getStore();
  const story = await store.latestStory();
  if (!story) {
    return (
      <div className="px-4">
        <h1 className="mt-2 font-serif text-4xl">Morning story</h1>
        <p className="mt-3 text-sm leading-6 text-muted">The 7 AM recap will land here after the first night.</p>
      </div>
    );
  }
  const events = await store.listEvents({ limit: 200 });
  const view = toStoryView(story, events);
  return (
    <article className="px-4">
      <p className="text-xs uppercase tracking-wide text-muted">{story.localDate}</p>
      <h1 className="mt-1 font-serif text-4xl leading-tight">{view.title}</h1>
      <p className="mt-4 text-base leading-7">{view.body}</p>
      <div className="mt-5 flex flex-col gap-4">
        {view.frames.map((frame) =>
          frame.imageUrl ? (
            <figure key={frame.id}>
              <Frame src={frame.imageUrl} alt={frame.caption ?? "Frame from the night"} />
              <figcaption className="mt-2 text-sm text-muted">{frame.caption}</figcaption>
            </figure>
          ) : null,
        )}
      </div>
    </article>
  );
}
