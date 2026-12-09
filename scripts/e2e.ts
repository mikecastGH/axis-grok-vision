async function main() {
const base = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const password = process.env.OWNER_PASSWORD;
const secret = process.env.INGEST_SECRET;
const snapshotSecret = process.env.SNAPSHOT_SECRET;
const cron = process.env.CRON_SECRET;
if (!password || !secret || !snapshotSecret || !cron) {
  console.error("OWNER_PASSWORD, INGEST_SECRET, SNAPSHOT_SECRET, and CRON_SECRET are required.");
  process.exit(1);
}

const health = await fetch(`${base}/api/health`);
if (!health.ok) throw new Error(`health ${health.status}`);

const login = await fetch(`${base}/api/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ password }),
});
if (!login.ok) throw new Error(`login ${login.status} ${await login.text()}`);
const cookie = login.headers.getSetCookie?.().map((item) => item.split(";")[0]).join("; ") || login.headers.get("set-cookie")?.split(";")[0] || "";
if (!cookie) throw new Error("login did not set a session cookie");

const away = await fetch(`${base}/api/settings`, {
  method: "PATCH",
  headers: { cookie, "content-type": "application/json" },
  body: JSON.stringify({ away: true }),
});
if (!away.ok) throw new Error(`could not turn Away on: ${away.status}`);

const { spawnSync } = await import("node:child_process");
const simulated = spawnSync("npx", ["tsx", "scripts/simulate.ts"], {
  cwd: process.cwd(),
  env: { ...process.env, BASE_URL: base, INGEST_SECRET: secret, SNAPSHOT_SECRET: snapshotSecret },
  encoding: "utf8",
});
if (simulated.status !== 0) {
  console.error(simulated.stdout);
  console.error(simulated.stderr);
  throw new Error("simulator failed");
}

const eventsResponse = await fetch(`${base}/api/events?scenario=simulator&limit=5`, { headers: { cookie } });
const eventsBody = (await eventsResponse.json()) as { events: { caption: string | null; imageUrl: string | null; alertStatus: string; scenario: string | null }[] };
const match = eventsBody.events.find((event) => event.scenario === "simulator");
if (!match?.imageUrl || !match.caption) throw new Error(`simulator event missing caption or snapshot: ${JSON.stringify(eventsBody)}`);
if (match.alertStatus !== "queued" && match.alertStatus !== "sent" && match.alertStatus !== "debounced") {
  throw new Error(`expected an alert, got ${match.alertStatus}`);
}

const chat = await fetch(`${base}/api/chat`, {
  method: "POST",
  headers: { cookie, "content-type": "application/json" },
  body: JSON.stringify({ question: "When did the fox show up?" }),
});
const chatBody = (await chat.json()) as { answer?: string; toolsUsed?: string[] };
if (!chat.ok || !chatBody.answer || !/fox/i.test(chatBody.answer)) throw new Error(`chat failed: ${JSON.stringify(chatBody)}`);

const story = await fetch(`${base}/api/cron/morning?force=1`, { headers: { authorization: `Bearer ${cron}` } });
const storyBody = (await story.json()) as { ok?: boolean; title?: string };
if (!story.ok || !storyBody.ok || !storyBody.title) throw new Error(`story failed: ${JSON.stringify(storyBody)}`);

const home = await fetch(`${base}/`, { headers: { cookie } });
const csp = home.headers.get("content-security-policy") ?? "";
if (!csp.includes("default-src 'self'") || !csp.includes("script-src 'self' 'unsafe-inline'")) {
  throw new Error(`content security policy missing: ${csp}`);
}
for (const [name, value] of [
  ["x-frame-options", "DENY"],
  ["x-content-type-options", "nosniff"],
  ["referrer-policy", "no-referrer"],
  ["cross-origin-opener-policy", "same-origin"],
] as const) {
  if (home.headers.get(name) !== value) throw new Error(`${name} was ${home.headers.get(name)}`);
}
const eventsHeaders = eventsResponse.headers.get("cache-control") ?? "";
if (!eventsHeaders.includes("no-store")) throw new Error(`events cache-control ${eventsHeaders}`);
if (!match.imageUrl) throw new Error("missing image");
const media = await fetch(`${base}${match.imageUrl}`, { headers: { cookie } });
const mediaCache = media.headers.get("cache-control") ?? "";
if (!media.ok || !mediaCache.includes("no-store")) throw new Error(`media cache ${media.status} ${mediaCache}`);
if (media.headers.get("cross-origin-resource-policy") !== "same-origin") throw new Error("media corp");

const querySecret = await fetch(`${base}/api/ingest/mqtt?secret=${encodeURIComponent(secret)}`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ source: "aoa", class: "human", state: "active" }),
});
if (querySecret.status !== 401) throw new Error(`query secret returned ${querySecret.status}`);
const stale = await fetch(`${base}/api/ingest/mqtt`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-ingest-secret": secret },
  body: JSON.stringify({ source: "aoa", class: "human", state: "active", publish_received_at: Date.now() - 10 * 60_000, scenario: "stale" }),
});
if (stale.status !== 400) throw new Error(`stale event returned ${stale.status}`);
const wrongImageSecret = await fetch(`${base}/api/ingest/snapshot?kind=event`, {
  method: "POST",
  headers: { "content-type": "image/jpeg", "x-ingest-secret": secret },
  body: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
});
if (wrongImageSecret.status !== 401) throw new Error(`mqtt secret on snapshot returned ${wrongImageSecret.status}`);

const assistant = process.env.ASSISTANT_TOKEN;
if (!assistant) throw new Error("ASSISTANT_TOKEN is required for the scope check");
const assistantEvents = await fetch(`${base}/api/events`, { headers: { authorization: `Bearer ${assistant}` } });
if (!assistantEvents.ok) throw new Error(`assistant events ${assistantEvents.status}`);
const assistantSettings = await fetch(`${base}/api/settings`, { headers: { authorization: `Bearer ${assistant}` } });
if (assistantSettings.status !== 403) throw new Error(`assistant settings ${assistantSettings.status}`);

const robots = await fetch(`${base}/robots.txt`);
const robotsText = await robots.text();
if (!robots.ok || !robotsText.includes("Disallow: /")) throw new Error("robots.txt was redirected or empty");

const { chromium } = await import("playwright-core");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", headless: true });
const page = await browser.newPage();
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error" && /hydration/i.test(message.text())) errors.push(message.text());
});
await page.goto(`${base}/login`);
await page.fill("#password", password);
await page.getByRole("button", { name: "Enter" }).click();
await page.getByRole("button", { name: "Snap now" }).waitFor();
const awayOn = (await page.getByText("Person and vehicle alerts are on all day.").count()) > 0;
await page.getByRole("switch", { name: "Away" }).click();
await page.getByText(awayOn ? "Daytime visitors stay quiet." : "Person and vehicle alerts are on all day.").waitFor();
await browser.close();
if (errors.length) throw new Error(`hydration errors: ${errors.join(" | ")}`);

console.log(JSON.stringify({ ok: true, caption: match.caption, alert: match.alertStatus, chat: chatBody.answer, story: storyBody.title, csp: true }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
