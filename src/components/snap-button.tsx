"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { setCaptureBusy, useCaptureBusy } from "@/components/capture-lock";

type SnapResponse = {
  status?: string;
  requestId?: string;
  eventId?: string;
  caption?: string | null;
  imageUrl?: string | null;
  message?: string;
  simulated?: boolean;
};

const POLL_MS = 1500;
const FRAME_WAIT_MS = 45_000;
const DESCRIBE_WAIT_MS = 60_000;

export function SnapButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const busy = useCaptureBusy();
  const blocked = busy === "peek";

  async function snap() {
    if (blocked) return;
    setPending(true);
    setCaptureBusy("snap");
    setNote("Asking the camera for a frame…");
    const started = Date.now();
    try {
      const response = await fetch("/api/snap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wait: true }),
      });
      let data = (await response.json()) as SnapResponse;
      if (!data.requestId && data.status !== "ready") {
        setNote(data.message ?? "Snap did not complete.");
        return;
      }
      if (data.status === "pending" || response.status === 202) {
        setNote("Waiting for the camera frame…");
        const found = await poll(data.requestId!, started, FRAME_WAIT_MS, (state) => state.status !== "pending" && state.status !== "published");
        if (!found) {
          setNote(data.message ?? "The snap was sent, but no new frame arrived.");
          return;
        }
        data = found;
      }
      if (data.simulated) {
        setNote("Demo frame refreshed.");
        router.refresh();
        return;
      }
      if (data.status === "describing" || (data.status === "ready" && !data.caption)) {
        setNote("Frame received. Describing…");
        router.refresh();
        const described = await poll(data.requestId!, Date.now(), DESCRIBE_WAIT_MS, (state) => state.status === "ready" && Boolean(state.caption));
        if (described) data = described;
      }
      if (data.status === "ready" || data.status === "describing") {
        setNote(data.caption || "New frame saved. The description is still being written.");
        router.refresh();
        return;
      }
      setNote(data.message ?? "Snap did not complete.");
    } catch {
      setNote("Snap did not complete. Try again in a moment.");
    } finally {
      setPending(false);
      setCaptureBusy(null);
    }
  }

  return (
    <div className="mt-4">
      <button
        type="button"
        onClick={snap}
        disabled={pending || blocked}
        className="h-14 w-full rounded-2xl bg-amber text-base font-semibold text-ink disabled:opacity-70"
      >
        {pending ? (note && note.includes("Describing") ? "Describing…" : "Watching for a frame…") : "Snap now"}
      </button>
      {blocked ? <p className="mt-2 text-sm leading-6 text-muted">Snap now is paused while a Peek is running, so the two do not take each other&apos;s frame.</p> : null}
      {note ? (
        <p className="mt-2 text-sm leading-6 text-muted" aria-live="polite">
          {note}
        </p>
      ) : null}
    </div>
  );
}

async function poll(
  requestId: string,
  started: number,
  timeoutMs: number,
  done: (state: SnapResponse) => boolean,
): Promise<SnapResponse | null> {
  while (Date.now() - started < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const response = await fetch(`/api/snap?requestId=${encodeURIComponent(requestId)}`);
    if (!response.ok) continue;
    const data = (await response.json()) as SnapResponse;
    if (done(data)) return data;
  }
  return null;
}
