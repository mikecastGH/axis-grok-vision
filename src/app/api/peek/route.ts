import { authorize, ownerOnly } from "@/lib/guard";
import { aiConfigured, isDemoMode, readConfig } from "@/lib/config";
import { cleanQuestion, peekCooldownSeconds } from "@/lib/peek";
import { publishSnapCommand } from "@/lib/snap";
import { getStore } from "@/lib/store";
import { metadataOnly } from "@/lib/metadata-mode";
import { newId } from "@/lib/store-memory";
import type { PeekRequest } from "@/lib/types";

export const maxDuration = 60;

function view(peek: PeekRequest) {
  return {
    requestId: peek.id,
    status: peek.status,
    question: peek.question,
    answer: peek.answer,
    requestedAt: peek.requestedAt,
    frameAt: peek.frameAt,
    blobCheck: peek.blobCheck,
    message: peek.detail,
  };
}

export async function POST(request: Request) {
  const denied = ownerOnly(await authorize(request));
  if (denied) return denied;
  if (await metadataOnly(await getStore())) return Response.json({ status: "metadata_only", message: "Metadata-only privacy mode is on, so no camera images are taken or sent. Turn it off in Settings to use this." }, { status: 409 });
  const config = readConfig();
  const store = await getStore();
  const body = (await request.json().catch(() => ({}))) as { question?: unknown };
  const question = cleanQuestion(body.question);

  if (!aiConfigured()) {
    return Response.json({ status: "ai_off", message: "AI is switched off for this app, so Peek cannot describe a frame." }, { status: 503 });
  }
  const wait = peekCooldownSeconds(await store.latestPeek(config.deviceId));
  if (wait > 0) {
    return Response.json({ status: "rate_limited", retryAfterSeconds: wait, message: `Peek is limited to one every 30 seconds. Try again in ${wait}s.` }, { status: 429 });
  }

  const now = new Date().toISOString();
  const peek: PeekRequest = {
    id: newId(),
    deviceId: config.deviceId,
    requestedAt: now,
    question,
    status: "waiting",
    answer: null,
    model: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    frameAt: null,
    blobCheck: null,
    detail: null,
    updatedAt: now,
  };
  await store.insertPeek(peek);

  if (!config.emqxApiKey || !config.emqxApiSecret) {
    const detail = isDemoMode()
      ? "Demo mode: the broker is not connected, so no camera can answer a peek."
      : "EMQX_API_KEY and EMQX_API_SECRET are not set, so Peek cannot reach the camera.";
    await store.updatePeek(peek.id, { status: "failed", detail });
    return Response.json({ ...view({ ...peek, status: "failed", detail }), message: detail }, { status: 503 });
  }
  const published = await publishSnapCommand(config, peek.id, now);
  if (published.status !== "published") {
    await store.updatePeek(peek.id, { status: "failed", detail: published.detail });
    return Response.json({ ...view({ ...peek, status: "failed", detail: published.detail }) }, { status: 502 });
  }
  return Response.json({ ...view(peek), published: true }, { status: 202 });
}

export async function GET(request: Request) {
  const denied = ownerOnly(await authorize(request));
  if (denied) return denied;
  const store = await getStore();
  const requestId = new URL(request.url).searchParams.get("requestId");
  if (!requestId) {
    const latest = await store.latestPeek(readConfig().deviceId);
    return Response.json(latest ? view(latest) : { status: "none" });
  }
  const peek = await store.getPeek(requestId);
  if (!peek) return Response.json({ error: "Unknown peek." }, { status: 404 });
  if (peek.status === "waiting" && Date.now() - Date.parse(peek.requestedAt) > 75_000) {
    const detail = "No frame arrived from the camera for this peek.";
    await store.updatePeek(peek.id, { status: "no_frame", detail, updatedAt: new Date().toISOString() });
    return Response.json(view({ ...peek, status: "no_frame", detail }));
  }
  return Response.json(view(peek));
}
