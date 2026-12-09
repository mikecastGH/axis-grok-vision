# Give your Axis camera Grok vision

An open-source starter kit that makes Axis IP surveillance cameras and sensors the source of visual data for Grok: it turns an Axis network camera into a small, private "what is happening outside" dashboard, described by Grok through the Vercel AI Gateway.
The dashboard in this kit is called **Axis Grok Vision**.

The camera only **dials out**: it publishes small MQTT event messages to a broker and uploads JPEG snapshots to this app over HTTPS. Nothing on the internet connects to the camera. Each frame is described in plain English, daytime frames feed a yard report and a 7-day trend, and a **Snap now** button asks the camera for a fresh picture through MQTT.

> Demo images: this kit ships only simple illustrated SVG placeholders in `public/demo/`. Add your own demo screenshot here if you want one; do not use images of your property in a public repo.

## Built from a live system

This kit was extracted from a real, private setup that runs on my own Axis outdoor camera (an AXIS P3267-LVE). Today that setup does morning yard reports, a snow log, on-demand snapshots, time-lapse, and metadata-only person and vehicle tracks. The camera is the starting point for getting visual data to Grok: a camera-to-Grok pipeline where Axis cameras supply the visual data and Grok runs in the cloud, never on the camera.

## What's next

This is just the start, and I want to keep building.

- **Multi-camera support:** bring more Axis cameras from my home lab into one dashboard.
- **Live digital model of the scene:** use the metadata stream (the `agv.track.v1` and `agv.counts.v1` schemas) to build a live digital model, or digital twin, of the scene, so Grok can reason over what is happening over time, not just describe single frames.

## Features

- **Scene descriptions.** Every snapshot (event, periodic or Snap now) gets a plain-English description: people, vehicles, animals, packages and activity, in neutral terms. No identity guesses and no face recognition.
- **Snap now via MQTT.** From the button or an assistant API call, the app publishes a command to the broker's REST API; the camera, subscribed to that topic, uploads a fresh JPEG. While Grok is still writing the description the button shows "Describing…", and a frame that has arrived but not been described yet is shown as "Frame received. Describing…".
- **Peek.** A one-frame look that is never saved. The app asks the camera for a snapshot the same way Snap now does, keeps the frame in memory only, lets Grok describe it or answer an optional question (for example "is there snow on the steps?"), and stores only the text answer. Peek is owner-only, limited to one every 30 seconds, and listed under **Recent peeks** as text. Snap now and Peek pause each other while one is running, so they cannot take each other's frame.
- **Daily Morning Yard Report.** A short readout of the daytime scene with practical yard-care to-dos, such as raking leaves or trimming shrubs. It is made once each morning from the first daylight frame between 6:00 and 9:59 local time; the morning cron also checks, and the refresh button makes a new one any time.
- **Snow & ice log.** Daylight frames add snow cover, a rough snow-depth estimate, ice risk, whether the walkway looks cleared and whether shoveling looks needed. A card under the yard report shows the current state and a 7-day grid. Depth estimates come from daylight frames only and are a guide, not a measurement.
- **Scene readings and trends.** About once an hour, a daytime frame is scored for sky/weather, light level, lawn length, leaf cover, snow on lawn and walkway, and plant condition, each with a confidence. A 7-day view shows trends.
- **Watch tab (`/watch`).** Built from structured details Grok returns in the same call that writes each description, so there is no extra model call:
  - **Package watch:** logs when a package appears and when it is gone. Package alerts follow the same night/away rules as other visual alerts.
  - **Leave-it-on checks:** exterior lights on in daylight, garage door open after dark, bins at the curb.
  - **Camera health:** dirty lens, spider web, snow/rain/ice on the housing, glare, and framing compared with a stored daylight reference view.
  - **Wildlife diary:** animals seen, with a weekly recap. Species are Grok's best guess from one frame.
  - **What changed since yesterday:** compares today's morning scene reading with the previous day's.
- **Heads up card.** On the dashboard, a short list of anything the Watch checks flagged.
- **Sound plus sight.** When the camera reports glass break, scream or shout, the app asks for a fresh frame and attaches Grok's description of what was going on to that audio event.
- **Seasonal time-lapse (`/timelapse`).** One daylight frame per day, the one closest to midday, is copied to a separate `timelapse/` prefix and kept for `TIMELAPSE_RETENTION_DAYS` (default 180, about a season). Other images follow `RETENTION_DAYS`.
- **Events.** Object-analytics and audio-analytics events (person, vehicle, glass break, scream, shout), optional email alerts at night or while Away, a filterable log, chat over the log, and a morning story.
- **Retention.** Events and snapshots older than `RETENTION_DAYS` (default 7) are deleted by a daily job, except the daily time-lapse frames.
- **Analytics metadata mode (optional, `METADATA_MODE=on`).** The camera's own object analytics send small text records (class, clothing or vehicle colors, direction, dwell time, zone) instead of pictures. An **Activity** card on the Watch tab shows today's counts by hour, the busiest hour, a 7-day comparison, the longest dwell and the latest tracks in words, and a **Metadata-only privacy mode** in Settings stops every image from leaving the camera. See [Metadata mode](#metadata-mode-optional).
- **Phone layout.** The bottom navigation respects the phone's safe area, so it does not cover the last card.

## Architecture

```mermaid
flowchart LR
  subgraph home["Your network"]
    cam["Axis camera"]
  end
  broker["MQTT broker<br/>(for example EMQX Cloud Serverless)"]
  subgraph vercel["Vercel"]
    app["Next.js app"]
    db[("Postgres<br/>(Neon)")]
    blob[("Private Blob store<br/>(snapshots)")]
    gw["AI Gateway<br/>ZDR per request"]
  end
  grok["Grok vision model<br/>(xAI or Vertex)"]
  user["You<br/>(owner sign-in)"]

  cam -- "outbound MQTT over TLS: events" --> broker
  cam -- "outbound HTTPS: JPEG snapshots" --> app
  broker -- "HTTP rule: events" --> app
  app -. "Snap now: REST publish" .-> broker
  broker -. "MQTT cmd/snap" .-> cam
  app --> db
  app --> blob
  app -- "image + prompt" --> gw --> grok
  user -- "HTTPS" --> app
```

Optional, for cameras on an isolated VMS network: [AgvProxy and AgvRelay](isolated-network/README.md) run on a computer between the camera and the internet, and only pass the two outbound paths above. Windows is the primary path (a VMS or NVR PC you already have); a Raspberry Pi is the no-spare-PC, always-on option; and macOS lets you try it from your laptop. The Windows installers and relay have been run end to end on Windows 10 (Windows PowerShell 5.1, .NET Framework 4.8.1) with the bundled [smoke test](isolated-network/README.md#smoke-test). The Raspberry Pi and macOS versions pass their smoke tests in Linux containers and a macOS simulation, and have not yet been run on real hardware.

## Metadata mode (optional)

Axis cameras can describe what they see without sending a picture. With AXIS Scene Metadata, the camera tracks each person or vehicle and publishes one consolidated record when the track ends. A small on-camera filter ([`camera/metadata-transform.jq`](camera/metadata-transform.jq)) keeps only the fields the app uses (class, colors, times, speed and at most 8 position samples) and drops plates, faces and images before anything leaves the camera.

```mermaid
flowchart LR
  cam["Axis camera<br/>object tracks"] -- "on-camera jq filter" --> mqtt["Analytics MQTT publisher<br/>axis/front-cam/scene/track"]
  mqtt -- "MQTT over TLS" --> broker["MQTT broker"]
  broker -- "HTTP rule 2" --> app["POST /api/ingest/scene"]
  app --> db[("agv.track.v1<br/>agv.counts.v1")]
```

- **Off by default.** Set `METADATA_MODE=on` to enable it. While it is off, `/api/ingest/scene` and the `/api/activity` routes answer 404, the Activity card and the privacy toggle are hidden, and nothing changes for existing setups.
- **Small.** One example measurement from a real camera run: the transform took 23 tracks in and published 1 (0 errors), and the data shrank from 202,678 bytes in to 1,745 bytes out. Tracks with no object class are dropped by the filter on purpose, so "in" is normally larger than "out". Raw tracks can run to hundreds of kilobytes and would not fit the app's 16 KB limit, so the on-camera filter is required.
- **Text only, enforced in code.** The parser reads an allow-list of fields. A message that carries a key matching plate, licence, image, face, crop, snapshot, thumbnail, portrait, identity, biometric (or a field called `data`), at any depth, or an encoded blob, is rejected whole with a 400 and nothing is stored. The storage tables have no column that could hold such a field. Tests cover the parser, the routes and the in-memory and file stores; the Postgres store uses the same text-only columns.
- **Camera-agnostic schemas.** Stored data leaves the app (the owner-only `GET /api/activity/export`) as `agv.track.v1` and `agv.counts.v1`, and the scene route also accepts `agv.track.v1` directly, so another camera or an edge box can feed the same dashboard. They are shaped so they could later feed a live scene model. See [docs/metadata-schemas.md](docs/metadata-schemas.md).
- **Metadata-only privacy mode.** Turning it on in Settings drops any uploaded image unread and unstored, blocks Snap now, Peek and frame descriptions, skips the frame model calls, and publishes a held `images: off` message that the camera's image rules can optionally use as an extra condition. A rule can be marked "allow one snapshot" if you want a single frame on a match; that is off unless you tick it.
- **Retention.** Tracks are kept for 30 days and hourly counts for 400 days, as text.
- **Camera setup.** Requires a camera that supports AXIS Scene Metadata and AXIS OS 12.11 or newer for the Data Transformation API (the steps were verified on an AXIS P3267-LVE Mic). Steps: [camera guide, section 9](docs/camera-guide.md#9-optional-analytics-metadata-metadata_modeon); broker rule: [SETUP.md, section 2](SETUP.md#metadata-rule-optional).

## Privacy design

- **The camera only dials out.** It opens MQTT over TLS to the broker and HTTPS to the app. No port forwarding, no inbound connection to the camera, and the camera's admin account stays on your LAN.
- **Zero data retention on every AI call.** Each model request sets `providerOptions.gateway.zeroDataRetention = true`. If no ZDR-capable provider can serve it, the app falls back to plain rule-based text; it never retries without ZDR. Set `AI_DISABLED=1` to skip the AI Gateway entirely.
  - ZDR through the AI Gateway requires a paid account: a Pro or Enterprise plan, or **purchased** AI Gateway credits. Free credits do not qualify. See [AI Gateway ZDR](https://vercel.com/docs/ai-gateway/security-and-compliance/zdr).
- **Private snapshots.** Images are stored in a private Blob store and served only through the app's authenticated media route.
- **Owner-only dashboard.** Sign-in with a password or password hash, signed session cookie, and origin checks on state-changing requests. Separate secrets for MQTT ingest and snapshot uploads; secrets in query strings are rejected.
- **Security headers.** Strict CSP and related headers on every response (see `src/lib/http.ts`).
- **Short retention.** Default 7 days for events and snapshots, 90 days for scene readings. Only the one-per-day time-lapse frame is kept longer (`TIMELAPSE_RETENTION_DAYS`, default 180).
- **Peek keeps no image.** A Peek frame is described from memory and never written to storage; only the text answer is kept.
- **Metadata-only option.** With `METADATA_MODE=on` you can switch to counts and directions only: uploaded images are dropped at the server unread and unstored, nothing is sent to a model, and no plate, face or identity field is ever accepted or stored. You can also stop uploads at the camera.
- **Descriptions, not identification.** People are described in plain terms (clothing, activity). The prompts forbid guessing identity.

## Quick start

Requirements: Node.js 20+, a Vercel account, an Axis camera with MQTT and HTTPS image recipients, and an MQTT broker that can forward messages to HTTPS (the guide uses EMQX Cloud Serverless).

1. **Run locally with demo data**

   ```bash
   npm install
   cp .env.example .env.local
   # set OWNER_PASSWORD and SESSION_SECRET (openssl rand -hex 32)
   DEMO_MODE=true npm run dev
   ```

   Open http://localhost:3000. `npm test` runs the test suite.

2. **Deploy to Vercel**

   Import this repo into Vercel. Add:
   - **Postgres:** Neon from the Vercel Marketplace. Sets `DATABASE_URL`.
   - **Snapshots:** a **private** Vercel Blob store connected to the project. Sets `BLOB_STORE_ID`.
   - **AI Gateway:** on Vercel the project's OIDC token is used. For ZDR, use Pro/Enterprise or buy AI Gateway credits.
   - **Secrets:** `OWNER_PASSWORD` (or `OWNER_PASSWORD_HASH`), `SESSION_SECRET`, `INGEST_SECRET`, `SNAPSHOT_SECRET`, `CRON_SECRET`. Use a different random value for each.
   - **Snap now:** `EMQX_API_BASE`, `EMQX_API_KEY`, `EMQX_API_SECRET` from your broker.

   Details and the full env table: [SETUP.md](SETUP.md).

3. **Set up the broker** so camera events are forwarded to `https://YOUR_APP_HOST/api/ingest/mqtt` with the `x-ingest-secret` header. See [SETUP.md, section 2](SETUP.md#2-mqtt-broker-emqx-cloud-serverless).

4. **Set up the camera**: MQTT client, event rules, HTTPS recipients, image rules, and the Snap now subscription. See the [camera guide](docs/camera-guide.md). Optional: [analytics metadata](#metadata-mode-optional).

5. **Optional isolated network**: [isolated-network/README.md](isolated-network/README.md).

### Configuration

| Variable | Purpose |
| --- | --- |
| `AI_MODEL` | Vision model. Default `spacexai/grok-4.20-non-reasoning`. Any image-capable AI Gateway model works. |
| `AI_DISABLED` | `1` skips the AI Gateway; plain-rule text only. |
| `DATABASE_URL` | Postgres (Neon). Without it, a local JSON file is used (laptop only). |
| `BLOB_STORE_ID` / `BLOB_READ_WRITE_TOKEN` | Private Vercel Blob. Without them, a local folder is used. |
| `EMQX_API_BASE` | Broker REST base for Snap now. No default. |
| `METADATA_MODE` | `on` enables camera analytics metadata (Activity card, scene ingest, privacy toggle). Default off. |
| `CAMERA_DEVICE_ID` | Device id used in topics and URLs. Default `front-cam`. |
| `TIMEZONE` | Display timezone. Default `UTC`. |
| `CAMERA_LAT`, `CAMERA_LON` | Approximate location for the daylight check only. Default: center of the contiguous US. |
| `APP_ORIGIN` | Extra allowed origin for state-changing requests, for example a custom domain. |
| `RETENTION_DAYS` | Days to keep events and snapshots. Default `7`. |
| `TIMELAPSE_RETENTION_DAYS` | Days to keep the one-per-day time-lapse frames. Default `180` (1-730). |

See [`.env.example`](.env.example) for every variable.

## Costs

Published list prices, checked December 2026. Prices change; follow the links.

| Service | Published price | Source |
| --- | --- | --- |
| Vercel Hobby | $0/month | [Vercel pricing](https://vercel.com/pricing) |
| Vercel Blob (Hobby) | 1 GB storage, 10K simple and 2K advanced operations, 10 GB transfer per month included | [Blob pricing](https://vercel.com/docs/vercel-blob/usage-and-pricing) |
| Neon Free | $0/month; 1 GB storage and 100 CU-hours per project per month | [Neon plans](https://neon.com/docs/introduction/plans) |
| EMQX Cloud Serverless | Free monthly quota: 1M session minutes, 1 GB traffic, 1M rule actions. Beyond it: $2 per million session minutes, $0.15 per GB, $0.25 per million rule actions | [EMQX pricing](https://docs.emqx.com/en/cloud/latest/price/pricing.html) |
| Grok 4.20 Non-Reasoning on AI Gateway | $1.25 per 1M input tokens, $2.50 per 1M output tokens | [Model page](https://vercel.com/ai-gateway/models/spacexai/grok-4.20-non-reasoning) |
| AI Gateway per-request ZDR | No additional cost, but needs Pro/Enterprise or purchased credits | [ZDR](https://vercel.com/docs/ai-gateway/security-and-compliance/zdr) |

Rough AI estimate: if one described frame uses about 2,500 input and 150 output tokens, that is about $0.003 per frame at the prices above, or under $0.30 a day at 96 periodic frames (every 15 minutes). Your token counts depend on image size and prompt length.

## Repository layout

```
src/                 Next.js app (pages, API routes, libraries)
db/schema.sql        Postgres schema (created automatically on first use)
camera/              On-camera transform for metadata mode (metadata-transform.jq)
tests/               Node test runner suites
scripts/             Simulator, e2e check, password hashing
docs/camera-guide.md Axis camera setup (section 9: analytics metadata)
docs/metadata-schemas.md  agv.track.v1 and agv.counts.v1
isolated-network/    Optional AgvProxy and AgvRelay for isolated VMS networks (Windows, Raspberry Pi, macOS)
SETUP.md             Vercel, storage, broker and env setup
```

## Development

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

## License

Released under the [MIT License](LICENSE). Third-party services (Vercel, Neon, EMQX, xAI) have their own terms.
