"use client";

import { useState } from "react";
import { setCaptureBusy, useCaptureBusy } from "@/components/capture-lock";

type PeekResponse = {
  requestId?: string;
  status?: string;
  question?: string | null;
  answer?: string | null;
  message?: string | null;
  error?: string;
  retryAfterSeconds?: number;
  blobCheck?: string | null;
};

const DONE = new Set(["ready", "failed", "no_frame", "ai_off"]);

export function PeekButton() {
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState(false);
  const [phase, setPhase] = useState<string | null>(null);
  const [result, setResult] = useState<PeekResponse | null>(null);
  const busy = useCaptureBusy();
  const blocked = busy === "snap";

  async function peek() {
    if (blocked) return;
    setPending(true);
    setCaptureBusy("peek");
    setResult(null);
    setPhase("Asking the camera for a frame…");
    try {
      const response = await fetch("/api/peek", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: question.trim() || undefined }),
      });
      const data = (await response.json()) as PeekResponse;
      if (!response.ok || !data.requestId) {
        setResult({ status: data.status ?? "failed", message: data.message ?? data.error ?? "Peek did not start." });
        return;
      }
      setPhase("Waiting for the camera frame…");
      const started = Date.now();
      while (Date.now() - started < 80_000) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const poll = await fetch(`/api/peek?requestId=${encodeURIComponent(data.requestId)}`);
        if (!poll.ok) continue;
        const current = (await poll.json()) as PeekResponse;
        if (current.status === "describing") setPhase("Describing…");
        if (current.status && DONE.has(current.status)) {
          setResult(current);
          return;
        }
      }
      setResult({ status: "no_frame", message: "No answer arrived in time. Try again in a moment." });
    } catch {
      setResult({ status: "failed", message: "Peek did not complete. Try again in a moment." });
    } finally {
      setPending(false);
      setPhase(null);
      setCaptureBusy(null);
    }
  }

  return (
    <div className="mt-3 rounded-2xl border border-line bg-panel p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-paper">Peek</p>
        <p className="text-xs text-muted">Peek: image is not saved</p>
      </div>
      <label className="mt-2 block">
        <span className="sr-only">Optional question for Peek</span>
        <input
          type="text"
          value={question}
          maxLength={200}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="Optional question, e.g. is there snow on the steps?"
          className="h-11 w-full rounded-xl border border-line bg-ink px-3 text-sm text-paper placeholder:text-muted"
        />
      </label>
      <button
        type="button"
        onClick={peek}
        disabled={pending || blocked}
        className="mt-2 h-12 w-full rounded-2xl border border-amber text-base font-semibold text-amber disabled:opacity-70"
      >
        {pending ? (phase ?? "Peeking…") : "Peek"}
      </button>
      {blocked ? <p className="mt-2 text-xs leading-5 text-muted">Peek is paused while Snap now is running, so the two do not take each other&apos;s frame.</p> : null}
      {result ? (
        <div className="mt-3" aria-live="polite">
          {result.question ? <p className="text-xs text-muted">Question: {result.question}</p> : null}
          {result.status === "ready" && result.answer ? (
            <p className="mt-1 whitespace-pre-line font-serif text-lg leading-7 text-paper">{result.answer}</p>
          ) : (
            <p className="mt-1 text-sm leading-6 text-muted">{result.message ?? "Peek did not complete."}</p>
          )}
          {result.status === "ready" ? (
            <p className="mt-1 text-xs text-muted">
              Only this text was saved.{" "}
              {result.blobCheck === "not_stored"
                ? "The image was never stored."
                : result.blobCheck === "deleted"
                  ? "The image was deleted after describing."
                  : result.blobCheck === "still_present"
                    ? "Warning: the image may still be in storage."
                    : ""}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
