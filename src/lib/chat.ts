import { gateway, isStepCount, tool, ToolLoopAgent, type LanguageModel } from "ai";
import { z } from "zod";
import { zdrProviderOptions } from "@/lib/ai";
import { aiConfigured, readConfig } from "@/lib/config";
import { formatWhen, startOfLocalDay } from "@/lib/time";
import type { MonitorEvent, Store } from "@/lib/types";

export type ChatTurn = { role: "user" | "assistant"; content: string };
export type ChatAnswer = { answer: string; toolsUsed: string[] };

const INSTRUCTIONS = `You answer questions about one home outdoor camera.
Use the tools to read the event log before you answer. Do not invent visits.
Do not identify people, read license plates, or describe clothing.
If an event was classified as an animal, do not call it a person.
Speak in a few plain sentences and mention the time of day.`;

export async function answerHouse(
  store: Store,
  question: string,
  history: ChatTurn[] = [],
  model?: LanguageModel,
): Promise<ChatAnswer> {
  if (!model && !aiConfigured()) return answerFromLog(store, question);
  const toolsUsed: string[] = [];
  try {
    const agent = new ToolLoopAgent({
      model: model ?? gateway(readConfig().aiModel),
      instructions: INSTRUCTIONS,
      stopWhen: isStepCount(5),
      maxRetries: 0,
      providerOptions: zdrProviderOptions,
      tools: houseTools(store, toolsUsed),
    });
    const prior = history.slice(-8).map((turn) => ({ role: turn.role, content: turn.content }));
    const result = await agent.generate({
      messages: [...prior, { role: "user", content: question }],
    });
    return { answer: result.text, toolsUsed };
  } catch {
    console.error(JSON.stringify({ msg: "chat_failed" }));
    return answerFromLog(store, question);
  }
}

export function houseTools(store: Store, toolsUsed: string[]) {
  return {
    searchEvents: tool({
      description: "Search the camera event log, including captions and whether a snapshot exists. Use this before answering who visited or when something happened.",
      inputSchema: z.object({
        since: z.string().optional().describe("ISO-8601 start, inclusive"),
        until: z.string().optional().describe("ISO-8601 end, inclusive"),
        aiClass: z.enum(["person", "vehicle", "animal", "delivery", "nothing"]).optional(),
        source: z.string().optional(),
        limit: z.number().int().min(1).max(40).optional(),
      }),
      execute: async (input) => {
        toolsUsed.push("searchEvents");
        const events = await store.listEvents({ ...input, limit: input.limit ?? 20 });
        return events.map(summarize);
      },
    }),
    getEvent: tool({
      description: "Read one event, its caption, and whether a snapshot is stored.",
      inputSchema: z.object({ id: z.string() }),
      execute: async ({ id }) => {
        toolsUsed.push("getEvent");
        const event = await store.getEvent(id);
        return event ? summarize(event) : { error: "No event with that id." };
      },
    }),
    latestStory: tool({
      description: "Read the newest morning recap of the night.",
      inputSchema: z.object({}),
      execute: async () => {
        toolsUsed.push("latestStory");
        const story = await store.latestStory();
        if (!story) return { story: null };
        return { title: story.title, body: story.body, localDate: story.localDate, frames: story.frameEventIds };
      },
    }),
  };
}

export async function answerFromLog(store: Store, question: string): Promise<ChatAnswer> {
  const settings = await store.getSettings();
  const toolsUsed = ["searchEvents"];
  const q = question.toLowerCase();
  const now = new Date();
  let since: string | undefined;
  let until: string | undefined;
  if (/\btoday\b|\btonight\b/.test(q)) since = startOfLocalDay(now, settings.timezone).toISOString();
  if (/last night|overnight/.test(q)) {
    const { lastNightWindow } = await import("@/lib/time");
    const window = lastNightWindow(now, settings.nightStart, settings.nightEnd, settings.timezone);
    since = window.start.toISOString();
    until = window.end.toISOString();
  }
  const events = await store.listEvents({ since, until, limit: 40 });
  if (/fox|animal/.test(q)) {
    const animals = events.filter((event) => event.aiClass === "animal" || /fox|animal/i.test(event.caption ?? ""));
    if (animals.length === 0) return { answer: "The log does not show an animal in that window.", toolsUsed };
    return { answer: animals.map((event) => `${formatWhen(event.occurredAt, settings.timezone)}: ${event.caption}`).join(" "), toolsUsed };
  }
  if (/stor(y|ies)|overnight recap|morning/.test(q)) {
    toolsUsed.push("latestStory");
    const story = await store.latestStory();
    if (!story) return { answer: "There is no morning story yet.", toolsUsed };
    return { answer: `${story.title}. ${story.body}`, toolsUsed };
  }
  const visitors = events.filter((event) => event.aiClass === "person" || event.aiClass === "delivery" || event.aiClass === "vehicle");
  if (visitors.length === 0) {
    return { answer: "Nobody and no vehicle show up in the log for that window.", toolsUsed };
  }
  const lines = visitors.map((event) => `${formatWhen(event.occurredAt, settings.timezone)}: ${event.caption ?? event.aiClass}`);
  const animalNote = events.some((event) => event.aiClass === "animal")
    ? " An animal also passed through, and it was not counted as a person."
    : "";
  return { answer: `${lines.join(" ")}${animalNote}`, toolsUsed };
}

function summarize(event: MonitorEvent) {
  return {
    id: event.id,
    time: event.occurredAt,
    source: event.source,
    class: event.aiClass,
    cameraClass: event.objectClass,
    kind: event.kind,
    caption: event.caption,
    alert: event.alertStatus,
    hasSnapshot: Boolean(event.snapshotKey),
  };
}
