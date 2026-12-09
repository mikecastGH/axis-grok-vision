"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ModePublish, PrivacyMode, SnapRule, Zone } from "@/lib/metadata-mode";

type Props = { mode: PrivacyMode; zones: Zone[]; rules: SnapRule[]; publish: ModePublish | null };

const EMPTY_RULE: SnapRule = { id: "", name: "", cls: "person", zone: "yard", minDwellS: 30, when: "night", allowSnap: false, enabled: true };

export function PrivacyModeSettings({ mode, zones, rules, publish }: Props) {
  const router = useRouter();
  const [on, setOn] = useState(mode === "metadata_only");
  const [list, setList] = useState<SnapRule[]>(rules);
  const [draft, setDraft] = useState<SnapRule>({ ...EMPTY_RULE, zone: zones[0]?.id ?? "any" });
  const [zoneText, setZoneText] = useState(JSON.stringify(zones, null, 1));
  const [note, setNote] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function save(body: Record<string, unknown>): Promise<boolean> {
    setPending(true);
    setNote(null);
    try {
      const response = await fetch("/api/activity/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await response.json()) as { error?: string; rules?: SnapRule[]; publish?: ModePublish | null };
      if (!response.ok) {
        setNote(data.error ?? "Could not save.");
        return false;
      }
      if (data.rules) setList(data.rules);
      if (body.mode && data.publish) setNote(`Camera message: ${data.publish.detail}`);
      else setNote("Saved.");
      router.refresh();
      return true;
    } catch {
      setNote("Could not save. Try again.");
      return false;
    } finally {
      setPending(false);
    }
  }

  async function toggle() {
    const next = !on;
    setOn(next);
    if (!(await save({ mode: next ? "metadata_only" : "normal" }))) setOn(!next);
  }

  async function addRule() {
    const id = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || `rule-${list.length + 1}`;
    await save({ rules: [...list.filter((r) => r.id !== id), { ...draft, id }] });
    setDraft({ ...EMPTY_RULE, zone: zones[0]?.id ?? "any" });
  }

  async function saveZones() {
    try {
      await save({ zones: JSON.parse(zoneText) });
    } catch {
      setNote("Zones must be valid JSON.");
    }
  }

  const input = "h-10 rounded-xl border border-line bg-panel-2 px-3 text-sm text-paper";
  return (
    <section aria-labelledby="privacy-heading" className="mt-6 rounded-2xl border border-line bg-panel p-4">
      <p id="privacy-heading" className="text-xs uppercase tracking-wide text-muted">Privacy · camera analytics</p>
      <button type="button" role="switch" aria-checked={on} onClick={toggle} disabled={pending} className="mt-3 flex h-14 w-full items-center justify-between rounded-2xl border border-line bg-panel-2 px-4 text-left">
        <span>
          <span className="block text-sm font-medium">Metadata only</span>
          <span className="block text-xs text-muted">{on ? "No images leave home. Snap, Peek, frame descriptions and periodic frames are off." : "Off: images and descriptions work as usual."}</span>
        </span>
        <span className={`relative h-7 w-12 shrink-0 rounded-full ${on ? "bg-amber" : "bg-panel"}`}>
          <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-paper transition-transform ${on ? "translate-x-5" : "translate-x-0.5"}`} />
        </span>
      </button>
      <p className="mt-2 text-xs leading-5 text-muted">
        Turning it on also sends a held &quot;images off&quot; message to the camera (topic axis/DEVICE/cmd/mode). Any image that still arrives is dropped without being stored.
        {publish ? ` Last camera message: ${publish.detail}` : ""}
      </p>

      <p className="mt-5 text-xs uppercase tracking-wide text-muted">Snapshot rules</p>
      <p className="mt-1 text-xs leading-5 text-muted">A rule marks matching tracks. Tick &quot;allow one snapshot&quot; to let that rule ask the camera for one frame, even in metadata-only mode (at most one every 2 minutes).</p>
      {list.length ? (
        <ul className="mt-2 flex flex-col gap-2">
          {list.map((rule) => (
            <li key={rule.id} className="flex items-center justify-between gap-2 text-sm text-paper">
              <span>
                {rule.name} · {rule.cls} in {rule.zone} ≥{rule.minDwellS}s · {rule.when === "night" ? "night/away" : "any time"}
                {rule.allowSnap ? <span className="ml-2 rounded-full border border-amber px-2 text-xs text-amber">snapshot</span> : null}
              </span>
              <button type="button" disabled={pending} onClick={() => save({ rules: list.filter((r) => r.id !== rule.id) })} className="text-xs text-muted underline">
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-muted">No rules.</p>
      )}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <input aria-label="Rule name" placeholder="Name, e.g. Yard at night" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={`${input} col-span-2`} />
        <select aria-label="Class" value={draft.cls} onChange={(e) => setDraft({ ...draft, cls: e.target.value as SnapRule["cls"] })} className={input}>
          <option value="person">Person</option>
          <option value="vehicle">Vehicle</option>
          <option value="bike">Bike</option>
          <option value="any">Any</option>
        </select>
        <select aria-label="Zone" value={draft.zone} onChange={(e) => setDraft({ ...draft, zone: e.target.value })} className={input}>
          {zones.map((z) => (
            <option key={z.id} value={z.id}>{z.name}</option>
          ))}
          <option value="any">Any zone</option>
        </select>
        <label className="flex items-center gap-2 text-sm text-paper">
          Min stay (s)
          <input type="number" min={0} max={3600} value={draft.minDwellS} onChange={(e) => setDraft({ ...draft, minDwellS: Number(e.target.value) })} className={`${input} w-20`} />
        </label>
        <select aria-label="When" value={draft.when} onChange={(e) => setDraft({ ...draft, when: e.target.value as SnapRule["when"] })} className={input}>
          <option value="night">Night or Away</option>
          <option value="any">Any time</option>
        </select>
        <label className="col-span-2 flex items-center gap-2 text-sm text-paper">
          <input type="checkbox" checked={draft.allowSnap} onChange={(e) => setDraft({ ...draft, allowSnap: e.target.checked })} />
          Allow one snapshot when this rule fires
        </label>
      </div>
      <button type="button" disabled={pending || !draft.name.trim()} onClick={addRule} className="mt-2 h-10 rounded-xl border border-line bg-panel-2 px-4 text-sm font-semibold text-paper disabled:opacity-60">
        Add rule
      </button>

      <details className="mt-5">
        <summary className="cursor-pointer text-xs uppercase tracking-wide text-muted">Zones (advanced)</summary>
        <p className="mt-1 text-xs leading-5 text-muted">Normalized polygons (0-1, x right, y down). The default &quot;Yard&quot; zone stands in for the AOA Yard area and covers the whole frame until you draw it.</p>
        <textarea aria-label="Zones JSON" value={zoneText} onChange={(e) => setZoneText(e.target.value)} rows={6} className="mt-2 w-full rounded-xl border border-line bg-panel-2 p-2 font-mono text-xs text-paper" />
        <button type="button" disabled={pending} onClick={saveZones} className="mt-2 h-10 rounded-xl border border-line bg-panel-2 px-4 text-sm font-semibold text-paper">
          Save zones
        </button>
      </details>
      {note ? <p className="mt-3 text-sm leading-6 text-muted">{note}</p> : null}
    </section>
  );
}
