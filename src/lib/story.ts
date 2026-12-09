import { generateText } from "ai";
import { metadataOnly } from "@/lib/metadata-mode";
import { zdrProviderOptions } from "@/lib/ai";
import { aiConfigured, readConfig } from "@/lib/config";
import { escapeHtml, getMailer, mailConfigured } from "@/lib/mail";
import { getMedia } from "@/lib/media";
import { newId } from "@/lib/store-memory";
import { formatWhen, lastNightWindow, localDateString } from "@/lib/time";
import type { MonitorEvent, Store, Story } from "@/lib/types";

/** Hobby cron fires once, at 07:00 UTC (7:00 AM in the default UTC timezone). Flex is on unless set to 0. */
export function morningFlexEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.MORNING_FLEX?.trim().toLowerCase();
  return value !== "0" && value !== "false" && value !== "off";
}

export async function buildMorningStory(store: Store, now = new Date(), options?: { force?: boolean }): Promise<{ story: Story | null; skipped?: string }> {
  const settings = await store.getSettings();
  const localDate = localDateString(now, settings.timezone);
  const existing = await store.storyForLocalDate(localDate);
  if (existing && !options?.force) return { story: existing };
  if (!options?.force) {
    const hour = new Intl.DateTimeFormat("en-US", {
      timeZone: settings.timezone,
      hour: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now).find((part) => part.type === "hour")?.value;
    const hourNumber = Number(hour) === 24 ? 0 : Number(hour);
    const flex = morningFlexEnabled();
    const allowed = hourNumber === 7 || (flex && (hourNumber === 6 || hourNumber === 8));
    if (!allowed) {
      return { story: null, skipped: `Local hour is ${hourNumber}. The daily story runs at 7 AM, or at 8 AM when the Hobby cron lands an hour later.` };
    }
  }

  const window = lastNightWindow(now, settings.nightStart, settings.nightEnd, settings.timezone);
  const events = await store.listEvents({
    since: window.start.toISOString(),
    until: window.end.toISOString(),
    limit: 200,
  });
  const frames = pickFrames(events);
  const draft = templateStory(events, frames, settings.timezone);
  const body = await maybeRewrite(draft.body);
  const story: Story = {
    id: newId(),
    localDate,
    periodStart: window.start.toISOString(),
    periodEnd: window.end.toISOString(),
    title: draft.title,
    body,
    frameEventIds: frames.map((event) => event.id),
    emailStatus: "skipped",
    createdAt: now.toISOString(),
  };
  const to = settings.alertEmail || process.env.ALERT_EMAIL_TO || "";
  if (to && mailConfigured()) {
    try {
      const attachments = [];
      const noImages = await metadataOnly(store);
      for (const frame of noImages ? [] : frames.slice(0, 3)) {
        if (!frame.snapshotKey) continue;
        const media = await getMedia(frame.snapshotKey);
        if (media) attachments.push({ filename: `${frame.id}.jpg`, content: media.bytes, contentType: media.contentType });
      }
      await getMailer().send({
        to,
        subject: `Axis Grok Vision · ${story.title}`,
        text: story.body,
        html: `<h1>${escapeHtml(story.title)}</h1><p>${escapeHtml(story.body)}</p>`,
        attachments,
      });
      story.emailStatus = "sent";
    } catch (error) {
      console.error(JSON.stringify({ msg: "story_email_failed" }));
      void error;
      story.emailStatus = "queued";
    }
  } else if (to) {
    story.emailStatus = "queued";
  }
  if (!existing) await store.insertStory(story);
  return { story: existing ?? story };
}

export function pickFrames(events: MonitorEvent[]): MonitorEvent[] {
  return [...events]
    .filter((event) => event.snapshotKey && event.kind !== "periodic")
    .sort((a, b) => score(b) - score(a) || Date.parse(a.occurredAt) - Date.parse(b.occurredAt))
    .slice(0, 3)
    .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
}

function score(event: MonitorEvent): number {
  if (event.source === "audio") return 8;
  if (event.aiClass === "person" || event.aiClass === "delivery") return 7;
  if (event.source === "tamper" || event.source === "health") return 6;
  if (event.aiClass === "vehicle") return 5;
  if (event.aiClass === "animal") return 4;
  return 2;
}

export function templateStory(events: MonitorEvent[], frames: MonitorEvent[], timeZone: string): { title: string; body: string } {
  const notable = events.filter((event) => event.kind === "event" && event.alertStatus !== "suppressed" && event.source !== "snapshot");
  const animals = events.filter((event) => event.aiClass === "animal");
  if (notable.length === 0 && animals.length === 0) {
    return {
      title: "A quiet night",
      body: "Nothing outside needed an alert overnight. The periodic frames stayed quiet.",
    };
  }
  const sentences = [...notable, ...animals.filter((event) => !notable.includes(event))]
    .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))
    .slice(0, 6)
    .map((event) => {
      const when = formatWhen(event.occurredAt, timeZone);
      const what = event.caption ?? `${event.aiClass ?? event.objectClass ?? event.source} was recorded`;
      return `${when}: ${what}`;
    });
  const frameNote = frames.length ? ` ${frames.length === 1 ? "One frame" : `${frames.length} frames`} stood out.` : "";
  return {
    title: "Overnight camera recap",
    body: `${sentences.join(" ")}${frameNote}`,
  };
}

async function maybeRewrite(draft: string): Promise<string> {
  if (!aiConfigured()) return draft;
  try {
    const config = readConfig();
    const result = await generateText({
      model: config.aiModel,
      maxRetries: 0,
      providerOptions: zdrProviderOptions,
      prompt: `Rewrite this home-camera overnight recap as two or three calm sentences for the owner. Do not add events. Do not identify people, read plates, or describe clothing.\n\n${draft}`,
    });
    return result.text.trim() || draft;
  } catch {
    console.error(JSON.stringify({ msg: "story_rewrite_failed" }));
    return draft;
  }
}
