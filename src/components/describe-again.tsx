"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function DescribeAgain({ eventId }: { eventId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function run() {
    setPending(true);
    setNote("Taking another look…");
    try {
      const response = await fetch("/api/describe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId }),
      });
      const data = (await response.json()) as { status?: string; message?: string; error?: string };
      if (data.status === "ok") {
        setNote(null);
        router.refresh();
      } else {
        setNote(data.message ?? data.error ?? "Could not describe that frame.");
      }
    } catch {
      setNote("Could not describe that frame. Try again in a moment.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-2">
      <button type="button" onClick={run} disabled={pending} className="text-sm font-semibold text-amber underline-offset-4 hover:underline disabled:opacity-70">
        {pending ? "Looking…" : "Describe again"}
      </button>
      {note ? <p className="mt-1 text-sm leading-6 text-muted">{note}</p> : null}
    </div>
  );
}
