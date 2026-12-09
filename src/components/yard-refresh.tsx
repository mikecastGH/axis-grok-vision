"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function YardRefresh({ label = "Refresh" }: { label?: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function refresh() {
    setPending(true);
    setNote("Taking a look at the yard…");
    try {
      const response = await fetch("/api/yard", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const data = (await response.json()) as { status?: string; message?: string; error?: string };
      if (data.status === "ok") {
        setNote(null);
        router.refresh();
      } else {
        setNote(data.message ?? data.error ?? "Could not refresh the report.");
      }
    } catch {
      setNote("Could not refresh the report. Try again in a moment.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={refresh}
        disabled={pending}
        className="h-10 rounded-xl border border-line bg-panel-2 px-4 text-sm font-semibold text-paper disabled:opacity-70"
      >
        {pending ? "Looking…" : label}
      </button>
      {note ? <p className="mt-2 text-sm leading-6 text-muted">{note}</p> : null}
    </div>
  );
}
