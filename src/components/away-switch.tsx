"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function AwaySwitch({ away }: { away: boolean }) {
  const router = useRouter();
  const [on, setOn] = useState(away);
  const [pending, setPending] = useState(false);

  async function toggle() {
    const next = !on;
    setOn(next);
    setPending(true);
    const response = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ away: next }),
    });
    setPending(false);
    if (!response.ok) {
      setOn(!next);
      return;
    }
    router.refresh();
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={toggle}
      disabled={pending}
      className="flex h-14 w-full items-center justify-between rounded-2xl border border-line bg-panel px-4 text-left"
    >
      <span>
        <span className="block text-sm font-medium">Away</span>
        <span className="block text-xs text-muted">{on ? "Person and vehicle alerts are on all day." : "Daytime visitors stay quiet."}</span>
      </span>
      <span className={`relative h-7 w-12 rounded-full ${on ? "bg-amber" : "bg-panel-2"}`}>
        <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-paper transition-transform ${on ? "translate-x-5" : "translate-x-0.5"}`} />
      </span>
    </button>
  );
}
