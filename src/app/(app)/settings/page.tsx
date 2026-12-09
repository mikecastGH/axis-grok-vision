import { connection } from "next/server";
import { Suspense } from "react";
import { SettingsForm } from "@/components/settings-form";
import { getStore } from "@/lib/store";
import { PrivacyModeSettings } from "@/components/privacy-mode";
import { getPrivacyMode, getRules, getZones, lastModePublish, metadataEnabled } from "@/lib/metadata-mode";

export default function Page() {
  return (
    <Suspense fallback={<p className="px-4 py-8 text-sm text-muted">Loading settings…</p>}>
      <Settings />
    </Suspense>
  );
}

async function Settings() {
  await connection();
  const store = await getStore();
  const [settings, meta, mode, zones, rules, publish] = await Promise.all([store.getSettings(), store.getMeta(), getPrivacyMode(store), getZones(store), getRules(store), lastModePublish(store)]);
  return (
    <div className="px-4">
      <h1 className="mt-2 font-serif text-4xl">Settings</h1>
      <p className="mt-2 text-sm leading-6 text-muted">
        Night hours use {settings.timezone}. Person and vehicle alerts wait for that window unless Away is on. Sounds alert immediately, with a pause between repeats.
      </p>
      <div className="mt-5">
        <SettingsForm settings={settings} demo={meta.demo} />
      </div>
      {metadataEnabled() ? <PrivacyModeSettings mode={mode} zones={zones} rules={rules} publish={publish} /> : null}
    </div>
  );
}
