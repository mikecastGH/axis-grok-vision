import { connection } from "next/server";
import { Suspense } from "react";
import { AwaySwitch } from "@/components/away-switch";
import { DescribeAgain } from "@/components/describe-again";
import { HeadsUp } from "@/components/heads-up";
import { PeekButton } from "@/components/peek-button";
import { RecentPeeks } from "@/components/recent-peeks";
import { readConfig } from "@/lib/config";
import { SnapButton } from "@/components/snap-button";
import { Timeline } from "@/components/timeline";
import { SnowCard } from "@/components/snow-card";
import { YardCard } from "@/components/yard-card";
import { Badge, DemoNote, Frame, badgeFor } from "@/components/ui";
import { getStore } from "@/lib/store";
import { formatClockLabel, formatWhen } from "@/lib/time";
import { toEventView, toStoryView } from "@/lib/view";
import { getWatchState } from "@/lib/watch";
import { getYardState } from "@/lib/yard";
import Link from "next/link";
import { getPrivacyMode, getZones, metadataEnabled } from "@/lib/metadata-mode";
import { attachTrackTags, recentSceneTracks } from "@/lib/tracks";

export default function Page({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  return (
    <Suspense fallback={<p className="px-4 py-8 text-sm text-muted">Loading…</p>}>
      <Home searchParams={searchParams} />
    </Suspense>
  );
}

async function Home({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  await connection();
  const params = await searchParams;
  const view: "all" | "activity" = params.view === "activity" ? "activity" : "all";
  const store = await getStore();
  const [settings, events, story, meta, yard, watch, peeks] = await Promise.all([
    store.getSettings(),
    store.listEvents({ limit: 60 }),
    store.latestStory(),
    store.getMeta(),
    getYardState(store),
    getWatchState(store),
    store.listPeeks(readConfig().deviceId, 3),
  ]);
  const [mode, zones, tracks] = await Promise.all([
    getPrivacyMode(store),
    getZones(store),
    metadataEnabled() ? recentSceneTracks(store, readConfig().deviceId) : Promise.resolve([]),
  ]);
  const metadataOnly = mode === "metadata_only";
  const views = attachTrackTags(events.map(toEventView), tracks, Object.fromEntries(zones.map((z) => [z.id, z.name])));
  const timeline = views
    .filter((event) => event.imageUrl || (metadataOnly && event.kind === "event" && event.source !== "snapshot"))
    .filter((event) => view === "all" || event.kind !== "periodic" || (event.aiClass && event.aiClass !== "nothing"))
    .slice(0, 24);
  const latest = views.find((event) => event.imageUrl) ?? null;
  const liveCount = events.filter((event) => !event.id.startsWith("demo_")).length;
  const storyView = story ? toStoryView(story, events) : null;

  return (
    <div className="md:grid md:grid-cols-2 md:gap-8 md:px-2">
      <section className="px-4">
        <DemoNote demo={meta.demo} liveCount={liveCount} />
        <h1 className="mb-3 mt-4 text-sm font-medium text-muted">What I see right now</h1>
        {latest?.imageUrl ? (
          <Frame src={latest.imageUrl} alt={latest.caption ?? "Latest camera frame"} priority />
        ) : (
          <div className="viewfinder flex aspect-video items-center justify-center text-sm text-muted">No frame yet</div>
        )}
        {latest ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Badge kind={badgeFor(latest)} label={badgeFor(latest) === "audio" ? "sound" : badgeFor(latest)} />
            <p className="text-sm text-muted">{formatWhen(latest.occurredAt, settings.timezone)}</p>
          </div>
        ) : null}
        <p className="mt-2 font-serif text-xl leading-8">{latest?.caption ?? (latest ? "Frame received. Describing…" : "The camera has not sent a frame yet.")}</p>
        {metadataOnly ? (
          <p className="mt-3 rounded-2xl border border-amber p-3 text-sm leading-6 text-paper">
            Metadata-only mode is on: no images leave home. Snap, Peek and frame descriptions are off; activity comes from the camera&apos;s own analytics. <Link href="/settings" className="text-amber">Settings</Link>
          </p>
        ) : (
          <>
            {latest ? <DescribeAgain eventId={latest.id} /> : null}
            <SnapButton />
            <PeekButton />
          </>
        )}
        <RecentPeeks peeks={peeks} timeZone={settings.timezone} />
        <YardCard state={yard} timeZone={settings.timezone} />
        <SnowCard snow={yard.snow} timeZone={settings.timezone} />
        <HeadsUp watch={watch} />
        <div className="mt-4 grid grid-cols-2 gap-3">
          <Link href="/watch" className="rounded-2xl border border-line bg-panel p-3 text-sm font-semibold text-amber">Watch: packages, checks, health, wildlife</Link>
          <Link href="/timelapse" className="rounded-2xl border border-line bg-panel p-3 text-sm font-semibold text-amber">Time-lapse ({watch.timelapseCount})</Link>
        </div>
      </section>
      <section className="mt-6 px-4 md:mt-4">
        <Timeline events={timeline} timeZone={settings.timezone} view={view} initialCount={5} />
        <h2 className="mt-6 text-sm font-medium text-muted">Tonight</h2>
        <p className="mt-1 text-sm leading-6 text-muted">
          Alerts {formatClockLabel(settings.nightStart)}–{formatClockLabel(settings.nightEnd)}, or anytime while you are away.
          Glass break, screams, and shouts alert at any hour.
        </p>
        <div className="mt-3">
          <AwaySwitch key={settings.away ? "away" : "home"} away={settings.away} />
        </div>
        {storyView ? (
          <Link href="/story" className="mt-4 block rounded-2xl border border-line bg-panel p-4">
            <p className="text-xs uppercase tracking-wide text-muted">Morning story</p>
            <p className="mt-1 font-serif text-2xl">{storyView.title}</p>
            <p className="mt-2 line-clamp-3 text-sm leading-6 text-muted">{storyView.body}</p>
          </Link>
        ) : null}
      </section>
    </div>
  );
}
