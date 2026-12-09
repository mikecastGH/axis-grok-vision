"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function ActivityRefresh() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function refresh() {
    setPending(true);
    setNote("Asking Grok (text only)…");
    try {
      const response = await fetch("/api/activity/summary", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) setNote(data.error ?? "Could not refresh the summaries.");
      else {
        setNote(null);
        router.refresh();
      }
    } catch {
      setNote("Could not refresh the summaries. Try again in a moment.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-3">
      <button type="button" onClick={refresh} disabled={pending} className="h-10 rounded-xl border border-line bg-panel-2 px-4 text-sm font-semibold text-paper disabled:opacity-70">
        {pending ? "Thinking…" : "Refresh Grok summaries"}
      </button>
      {note ? <p className="mt-2 text-sm leading-6 text-muted">{note}</p> : null}
    </div>
  );
}
