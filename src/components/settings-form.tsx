"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { Settings } from "@/lib/types";

export function SettingsForm({ settings, demo }: { settings: Settings; demo: boolean }) {
  const router = useRouter();
  const [form, setForm] = useState(settings);
  const [note, setNote] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setNote(null);
    const response = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...form,
        debounceMinutes: Number(form.debounceMinutes),
      }),
    });
    setPending(false);
    setNote(response.ok ? "Saved." : "Could not save.");
    if (response.ok) router.refresh();
  }

  async function clearSamples() {
    if (!window.confirm("Remove the sample night from this dashboard?")) return;
    const response = await fetch("/api/demo/clear", { method: "POST" });
    if (response.ok) router.refresh();
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  async function logoutEverywhere() {
    await fetch("/api/auth/logout-all", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  async function deleteTestEvents() {
    const response = await fetch("/api/events/purge-test", { method: "POST" });
    setNote(response.ok ? "Test events removed." : "Could not remove test events.");
    if (response.ok) router.refresh();
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <label className="block text-sm">
        Night starts
        <input
          type="time"
          value={form.nightStart}
          onChange={(event) => setForm({ ...form, nightStart: event.target.value })}
          className="mt-1 h-12 w-full rounded-2xl border border-line bg-panel px-3"
        />
      </label>
      <label className="block text-sm">
        Night ends
        <input
          type="time"
          value={form.nightEnd}
          onChange={(event) => setForm({ ...form, nightEnd: event.target.value })}
          className="mt-1 h-12 w-full rounded-2xl border border-line bg-panel px-3"
        />
      </label>
      <label className="block text-sm">
        Quiet repeat alerts for (minutes)
        <input
          type="number"
          min={1}
          max={180}
          value={form.debounceMinutes}
          onChange={(event) => setForm({ ...form, debounceMinutes: Number(event.target.value) })}
          className="mt-1 h-12 w-full rounded-2xl border border-line bg-panel px-3"
        />
      </label>
      <label className="block text-sm">
        Alert email
        <input
          type="email"
          value={form.alertEmail}
          onChange={(event) => setForm({ ...form, alertEmail: event.target.value })}
          placeholder="you@example.com"
          className="mt-1 h-12 w-full rounded-2xl border border-line bg-panel px-3"
        />
      </label>
      <button type="submit" disabled={pending} className="h-12 rounded-2xl bg-amber font-semibold text-ink disabled:opacity-70">
        {pending ? "Saving…" : "Save"}
      </button>
      {note ? <p className="text-sm text-muted">{note}</p> : null}
      {demo ? (
        <button type="button" onClick={clearSamples} className="h-12 rounded-2xl border border-line">
          Remove sample events
        </button>
      ) : null}
      <button type="button" onClick={deleteTestEvents} className="h-12 rounded-2xl border border-line">
        Delete test events
      </button>
      <button type="button" onClick={logoutEverywhere} className="h-12 rounded-2xl border border-line">
        Sign out everywhere
      </button>
      <button type="button" onClick={logout} className="h-12 rounded-2xl border border-line text-muted">
        Sign out
      </button>
    </form>
  );
}
