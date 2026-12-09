# Setup

The camera never accepts a connection from the internet. It publishes MQTT to EMQX and uploads JPEGs to this app. EMQX Cloud Serverless **does** support both pieces this app uses:

- **HTTP Server data integration.** Serverless can create an HTTP Server connector (plus Kafka). The cap is 2 connectors, 4 rules, and 1 action per rule. This guide uses 1 connector and 1 rule.
- **REST publish.** `POST <EMQX_API_BASE>/publish` (your deployment's REST base, ending in `/api/v5`) with HTTP Basic auth (App ID / App Secret) is a documented Serverless API. Snap now calls that endpoint. A `202` with `no_matching_subscribers` means the publish was accepted and the camera is not subscribed.

Do not turn on scene-metadata publishers (`com.axis.scene.frame.v1` and the object-track topics). They can include faces, plates, and clothing, and they will burn the 10 publish-per-second client cap.

The included quota is 1,000,000 session minutes, 1 GB of traffic, and 1,000,000 rule actions per month. This deployment is suspended rather than charged after that. EMQX's public price table also lists $0.25 per extra million rule actions, so treat the free quota as a ceiling either way. Event-only MQTT stays far under it. A 15-minute snapshot goes over HTTPS, not MQTT.

Replace `https://YOUR_APP` with the deployed origin, and `front-cam` if you change `CAMERA_DEVICE_ID`.

## 1. Vercel, Neon, Blob, and env vars

1. Import this repo as a Vercel project.
2. Storage → Create → Neon (Marketplace). Connect it to the project so `DATABASE_URL` is set. The app creates the tables in `db/schema.sql` on first use.
3. Storage → Blob → create a **private** store and connect it to the project. That sets `BLOB_STORE_ID`. OIDC is used on Vercel. For a laptop, create a read-write token and set `BLOB_READ_WRITE_TOKEN`.
4. AI Gateway: on Vercel the project OIDC token is enough. Locally create an AI Gateway key and set `AI_GATEWAY_API_KEY`. The default model is `spacexai/grok-4.20-non-reasoning` (override with `AI_MODEL`), which has zero-data-retention provider coverage. Every call sets `zeroDataRetention: true` and is not retried without it. If no ZDR provider can serve the call, the app uses the plain-rule caption, story, or chat. Set `AI_DISABLED=1` to skip the gateway entirely.
5. Generate secrets: `openssl rand -hex 32` for `SESSION_SECRET`, `INGEST_SECRET`, `SNAPSHOT_SECRET`, `ASSISTANT_TOKEN`, and `CRON_SECRET`. They are four different values plus the session secret. Do not reuse one secret for MQTT and snapshots.
6. Set `OWNER_PASSWORD` to a long password, or set `OWNER_PASSWORD_HASH` from `npm run hash-password -- 'phrase'` and leave the plain password unset.
7. Email is optional. Set `RESEND_API_KEY`, `ALERT_EMAIL_FROM` (a verified Resend sender), and `ALERT_EMAIL_TO`. Without them, alerts stay **queued** in the database.
8. Leave `DEMO_MODE` unset in production.

| Name | Required | Notes |
| --- | --- | --- |
| `OWNER_PASSWORD` or `OWNER_PASSWORD_HASH` | yes | Dashboard sign-in |
| `SESSION_SECRET` | yes | Signs the session cookie |
| `INGEST_SECRET` | yes | EMQX `x-ingest-secret` header only. MQTT ingest. |
| `SNAPSHOT_SECRET` | yes | Camera HTTPS Basic password. Snapshot ingest only. |
| `AI_DISABLED` | no | Set to `1` to skip AI Gateway. Captions, the story, and chat use the plain rules. |
| `ASSISTANT_TOKEN` | for Snap API | Bearer token for an outside assistant |
| `CRON_SECRET` | yes on Vercel | Vercel sends it as `Authorization: Bearer` |
| `DATABASE_URL` | yes on Vercel | Neon |
| `BLOB_STORE_ID` | yes on Vercel | Private Blob store |
| `BLOB_READ_WRITE_TOKEN` | local Blob only | Not needed when OIDC is connected |
| `AI_GATEWAY_API_KEY` | local AI | OIDC covers Vercel |
| `AI_MODEL` | no | Default `spacexai/grok-4.20-non-reasoning` |
| `RESEND_API_KEY` | to send mail | Otherwise alerts queue |
| `ALERT_EMAIL_FROM` | to send mail | Verified sender |
| `ALERT_EMAIL_TO` | no | Can also be set in Settings |
| `EMQX_API_KEY` | for Snap now | App ID, shown once |
| `EMQX_API_SECRET` | for Snap now | App Secret, shown once |
| `METADATA_MODE` | no | `on` enables camera analytics metadata (scene ingest, Activity card, privacy toggle). Default off. See [Metadata rule](#metadata-rule-optional). |
| `EMQX_API_BASE` | for Snap now | Your broker's REST base, `https://YOUR_DEPLOYMENT.ala.<region>.emqxsl.com:8443/api/v5`. No default. |
| `CAMERA_DEVICE_ID` | no | Default `front-cam` |
| `TIMEZONE` | no | Default `UTC` |
| `RETENTION_DAYS` | no | Default `7` |
| `TIMELAPSE_RETENTION_DAYS` | no | Days to keep the daily time-lapse frames. Default `180` (1-730) |
| `ALERT_GRACE_MS` | no | Wait for the JPEG before emailing. Default `8000` |
| `SNAP_WAIT_MS` | no | How long Snap now waits. Max 15000 |
| `DEMO_MODE` | no | `true` seeds a sample night when the log is empty |
| `MORNING_FLEX` | no | Defaults on. Set to `0` to require exactly 7:00 AM UTC. |
| `APP_ORIGIN` | no | Extra origin allowed for state-changing requests, for example `https://camera.example.com` |
| `CAMERA_LAT`, `CAMERA_LON` | no | Approximate camera coordinates for the daylight check only. Default: center of the contiguous US |

### Storage choices

- **Events and readings:** set `DATABASE_URL` (Neon Postgres from the Vercel Marketplace, or any Postgres URL the Neon serverless driver accepts). Without it, the app writes a local JSON file (`STORE_PATH`, default `data/store.json`), which is fine on a laptop and is lost between runs on Vercel.
- **Snapshots:** set `BLOB_STORE_ID` (private Vercel Blob store connected to the project, OIDC) or `BLOB_READ_WRITE_TOKEN`. Without either, snapshots go to a local folder (`MEDIA_DIR`, default `data/blobs`).

Cron in `vercel.json`. Both run once a day, which is the Hobby limit. Hobby may invoke a job any time during that clock hour.

- Morning story: `0 7 * * *` (07:00 UTC) calls `/api/cron/morning`. That is 7:00 AM in the default UTC timezone. Flex is on by default, so a landing in the 6 AM or 8 AM local hour still writes the one story for that local date. If you set `TIMEZONE` to another zone, change this schedule to about 7 AM in that zone. A repeat the same morning does not send another email.
- Retention: `30 8 * * *` (08:30 UTC) calls `/api/cron/retention` and deletes events and blobs older than 7 days.

Snap now waits at most 15 seconds and its function `maxDuration` is 20 seconds. Chat is 30 seconds. The two cron routes are 60 seconds. Hobby allows up to 300 seconds, so none of these need Pro.

## 2. MQTT broker (EMQX Cloud Serverless)

Create a Serverless deployment in the region nearest you. Copy its broker host, MQTT TLS port `8883`, WebSocket TLS port `8084`, and REST base `https://YOUR_DEPLOYMENT.ala.<region>.emqxsl.com:8443/api/v5` from the deployment overview.

Another MQTT broker works if it can forward messages to an HTTPS endpoint and publish over a REST API. EMQX Cloud Serverless is the one these steps were tested with.

### MQTT user

1. Open your deployment.
2. **Access Control → Authentication → Add**.
3. Choose **Password-Based**, database **Built-in Database**. Save.
4. Add a user. Username `camera`. Generate a long password and store it in your password manager. This password is only for the camera. Do not put it in Vercel.

### Authorization

Default mode is a **blacklist**: anything not denied is allowed. Switch to **Whitelist** if the page has that control, then add only the two Allow rows.

If you cannot switch modes, add these username rules **in this order** (first match wins):

1. Username `camera`, topic `axis/front-cam/event/#`, action **Publish**, **Allow**.
2. Username `camera`, topic `axis/front-cam/cmd/#`, action **Subscribe**, **Allow**.
3. Username `camera`, topic `#`, action **Publish**, **Deny**.
4. Username `camera`, topic `#`, action **Subscribe**, **Deny**.

The REST API publishes as the deployment, not as this user, so the API key does not need an MQTT ACL. Do not add `+` or `#` as a username.

### API key for Snap now

1. Deployment **Overview**.
2. **Deployment API Key → + New API Key**.
3. Serverless keys are full access. The App Secret is shown once.
4. App ID → `EMQX_API_KEY`. App Secret → `EMQX_API_SECRET`.

### HTTP Server rule

1. **Data Integration → HTTP Server** (under Web Service).
2. Connector name `vercel_ingest`.
3. URL `https://YOUR_APP` (no path).
4. Header `x-ingest-secret` = the `INGEST_SECRET` value.
5. Leave OAuth off. Test, then create.
6. **New Rule**. SQL:

```sql
SELECT
  topic,
  clientid,
  qos,
  timestamp AS publish_received_at,
  payload.source AS source,
  payload.class AS class,
  payload.state AS state,
  payload.scenario AS scenario
FROM
  "axis/+/event/#"
```

7. Action on connector `vercel_ingest`. Method **POST**. URL path `/api/ingest/mqtt`. Header `Content-Type: application/json`. Body:

```json
{
  "topic": "${topic}",
  "clientid": "${clientid}",
  "qos": ${qos},
  "publish_received_at": ${publish_received_at},
  "source": "${source}",
  "class": "${class}",
  "state": "${state}",
  "scenario": "${scenario}"
}
```

8. Confirm. One rule is enough for every event topic.

Use **Try It Out** with topic `axis/front-cam/event/aoa` and payload `{"source":"aoa","class":"human","state":"active","scenario":"yard"}`. If `payload.source` is empty because the payload stayed a string, the app also accepts a body whose `payload` field is that JSON string. In that case set the action body to:

```json
{
  "topic": "${topic}",
  "clientid": "${clientid}",
  "qos": ${qos},
  "publish_received_at": ${publish_received_at},
  "payload": "${payload}"
}
```

### Metadata rule (optional)

Only if you turn on [metadata mode](README.md#metadata-mode-optional) (`METADATA_MODE=on` in Vercel, then redeploy). Two small changes in the broker:

1. **Authorization.** Add one Allow row for the camera user, above the Deny rows: username `camera`, topic `axis/front-cam/scene/#`, action **Publish**, **Allow**. The `axis/+/scene/#` filter in the rule below is the same topic family.
2. **A second rule on the same connector.** **Data Integration → Rules → New Rule**, SQL:

```sql
SELECT
  topic,
  clientid,
  timestamp AS publish_received_at,
  payload
FROM
  "axis/+/scene/#"
```

   Add an action on the **existing** `vercel_ingest` connector (do not create a new connector). Method **POST**, URL path `/api/ingest/scene`, header `Content-Type: application/json`. Do not add a secret header to the action: it inherits the connector's authentication, including the `x-ingest-secret` header you set on the connector in step 4 above. Body:

```json
{
  "topic": "${topic}",
  "publish_received_at": ${publish_received_at},
  "payload": ${payload}
}
```

3. Use **Try It Out** with topic `axis/front-cam/scene/track` and a small filtered track (`npx tsx scripts/simulate-scene.ts` prints one). Expect HTTP 200. A track with no person, vehicle or bike class returns 200 with `ignored`; a message with an image, plate or face field returns 400 on purpose. If the app answers 404, `METADATA_MODE` is not `on` yet.

EMQX Cloud Serverless allows 4 rules and has a per-client publish limit, which is plenty for one record per finished track. Then do the [camera steps](docs/camera-guide.md#9-optional-analytics-metadata-metadata_modeon).

## 3. Camera web UI

Confirm the device page says **AXIS P3267-LVE Mic**. No firmware step. Keep the administrator account on the LAN only. Do not put it in this app.

### Audio, without streaming

1. Open **Audio**. Turn the built-in microphone on if it is off.
2. Leave **audio streaming off**. Analytics does not need it, and this app never asks for audio.
3. **Analytics → AXIS Audio analytics**. The level graph should move when you talk near the camera. A flat graph means the mic is still off.
4. **Audio classification**: on for **Glass break**, **Scream**, and **Shout**. Off for **Speech**. Off for **Human presence** and **Coughing fit** if they are listed.
5. Leave adaptive audio detection off until a quiet evening shows it does not false-trigger. The app stores an adaptive spike and does not email it.

### Object Analytics

1. **Analytics → AXIS Object Analytics → Open**.
2. Add a scenario. Type **Object in area**. Name `Yard`.
3. Object classes: humans and vehicles (cars, buses, trucks, bikes).
4. Draw the include area across the entry, path, and driveway. People are detected at their feet, so the area has to cover the ground.
5. Do **not** put a night schedule on the scenario. The app's night window and Away switch decide when to email. A camera-side night schedule would hide a daytime visitor while you are away.
6. Skip counting, occupancy, tailgating, and hard hats.
7. Do not enable Analytics MQTT scene publishers.

Optional later, same MQTT pattern: **Analytics → AXIS Image Health Analytics**, and a rule for **Casing open**. The app emails tamper, casing open, blocked, redirected, blur, and underexposed.

### Trust the broker

1. Download `https://assets.emqx.com/data/emqxsl-ca.crt`.
2. **System → Security → Certificates**. Add the file as a CA certificate.
3. **System → MQTT → MQTT client**.
4. Turn the client on.
5. Host: your broker host from the deployment overview.
6. Protocol **MQTT over SSL**. Port `8883`.
7. Validate the server certificate, and select the EMQX CA if the form asks for one.
8. ALPN empty.
9. Username `camera`. Password from the EMQX user. Client ID `axis-front-cam`.
10. Clean session on. Reconnect automatically on. Keep alive 60.
11. Device topic prefix can stay at its default. Leave **Use device topic prefix** off on every publish and subscription below so the topic is exactly what you type.
12. Connect message off. Last Will off.
13. Save. Status should become connected.

If the home network blocks 8883, switch the protocol to **MQTT over WebSocket Secure** and set the port to `8084`. Do not assume ALPN on 443 unless you have confirmed this Serverless deployment serves MQTT there.

### Publish the events

For each row, **System → Events → Rules → Add**. Condition as listed. Action **MQTT → Send MQTT publish message**. QoS **1**. Retain **off**. Use device topic prefix **off**. Payload is the JSON, as one line is fine.

| Rule name | Condition | Topic | Payload |
| --- | --- | --- | --- |
| AOA human | Object Analytics: the Yard scenario, human | `axis/front-cam/event/aoa` | `{"source":"aoa","class":"human","state":"active","scenario":"yard"}` |
| AOA vehicle | Object Analytics: the Yard scenario, vehicle | `axis/front-cam/event/aoa` | `{"source":"aoa","class":"vehicle","state":"active","scenario":"yard"}` |
| Glass break | Audio analytics: Glass break detected | `axis/front-cam/event/audio` | `{"source":"audio","class":"glass_break","state":"active","scenario":"audio"}` |
| Scream | Audio analytics: Scream detected | `axis/front-cam/event/audio` | `{"source":"audio","class":"scream","state":"active","scenario":"audio"}` |
| Shout | Audio analytics: Shout detected | `axis/front-cam/event/audio` | `{"source":"audio","class":"shout","state":"active","scenario":"audio"}` |

The condition names in the list are the ones AXIS OS shows under Object Analytics and Audio analytics. If a vehicle condition is split by type, make one rule each for car, bus, truck, and bike, and put that word in `class`.

**Wait between actions**: `00:00:30` on the human and vehicle rules, `00:00:10` on the audio rules. The app also debounces, default 10 minutes, editable in Settings.

If a rule also fires when the object leaves, that second message can use `"state":"inactive"`. The app stores it and does not email it.

### Snapshots

**System → Events → Recipients → Add**, three times. Type **HTTPS**. Username `ingest`. Password = `SNAPSHOT_SECRET`. Validate server certificate **on**.

| Name | URL |
| --- | --- |
| `vercel-event` | `https://YOUR_APP/api/ingest/snapshot?kind=event&device=front-cam` |
| `vercel-periodic` | `https://YOUR_APP/api/ingest/snapshot?kind=periodic&device=front-cam` |
| `vercel-snap` | `https://YOUR_APP/api/ingest/snapshot?kind=snap&device=front-cam` |

Username `ingest`. Password = `SNAPSHOT_SECRET`, not the EMQX secret. The app does not accept a secret in the query string. If a recipient has a custom-header field, you can send `x-ingest-secret` with the same `SNAPSHOT_SECRET` instead of the password.

Rules:

1. **Images on detection.** Condition: the same Object Analytics or audio conditions as the MQTT rules (you can add one rule per condition). Action **Send images through HTTPS**. Recipient `vercel-event`. Maximum images **2**. A short prebuffer and postbuffer, about 1 second, is enough. This is the frame that gets linked to the event.
2. **Every 15 minutes.** **System → Events → Schedules → Add**. Name `Every 15 minutes`. Type **Pulse**. Repeat every `15` minutes. Save. New rule: condition **Pulse → Every 15 minutes**. Action **Send images through HTTPS**. Recipient `vercel-periodic`. Maximum images **1**. Prebuffer 0. These are tagged periodic and never alert.
3. **Snap now.** **System → MQTT → MQTT subscriptions → Add**. Subscription filter `axis/front-cam/cmd/snap`. Use device topic prefix **off**. Type **Stateless**. QoS **1**. Save. New rule: condition **MQTT → Stateless**, topic `axis/front-cam/cmd/snap`. Action **Send images through HTTPS**. Recipient `vercel-snap`. Maximum images **1**. Prebuffer 0.

The server publishes `{ "action": "snap", "requestId": "...", "at": "..." }` and does not set the retain flag, so a reconnect does not fire an old snap.

Privacy masks, if you want them, are in the camera's video settings. Mask a neighbor's window before any snapshot leaves the house.

## 4. Try it

Dashboard: open `/`, sign in, turn **Away** on or wait until the night window (default 10:00 PM–7:00 AM). A person or vehicle in the area should show up with a caption and a queued or sent alert. A shout, scream, or glass break alerts in the daytime too. Periodic frames do not.

Snap now, from the button or from an assistant:

```bash
curl -sS -X POST "https://YOUR_APP/api/snap" \
  -H "Authorization: Bearer $ASSISTANT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"wait":true,"timeoutMs":15000}'
```

`status: "ready"` includes `imageUrl`, `caption`, and `class`. Fetch `imageUrl` with the same bearer token. `status: "pending"` means the broker accepted it and the JPEG did not arrive within the wait; poll `GET /api/snap?requestId=...`. `status: "no_subscriber"` means the camera is not subscribed to `axis/front-cam/cmd/snap`. The timeout is a normal result, not a crash.

Without the camera:

```bash
INGEST_SECRET=... SNAPSHOT_SECRET=... BASE_URL=http://127.0.0.1:3000 npm run simulate
```

`DEMO_MODE=true` fills an empty log with a sample night so the dashboard is readable before the camera is connected. Remove those rows in Settings.

Ask the house things like "Did anyone come by today?" or "When did the fox show up?". The morning story is emailed and shown at 7:00 AM UTC. Anything older than 7 days, events and blobs, is deleted by the daily job.

## 5. Dashboard features

These work with the same camera setup above. Snap now and Peek both use the Snap now subscription (`axis/front-cam/cmd/snap`) and the `vercel-snap` HTTPS recipient.

- **Snap now.** The button shows "Describing…" until Grok has written the description. The API (`POST /api/snap`, `GET /api/snap?requestId=...`) returns `status: "describing"` after the frame arrives and before its description is ready, then `"ready"`.
- **Peek.** Owner-only. `POST /api/peek` with an optional JSON body `{"question": "..."}` (up to 200 characters) asks the camera for one frame. The snapshot upload is claimed by the waiting peek before anything is stored: the frame stays in memory, no image and no event row are written, and only the text answer is saved in the `peek_requests` table. Poll `GET /api/peek?requestId=...`. Limited to one peek every 30 seconds (`429` with `retryAfterSeconds`). While Snap now or Peek is running, the other button is paused so they do not take each other's frame.
- **Daily Morning Yard Report.** Made once per local day from the first daylight frame between 6:00 and 9:59 local time. The morning cron (`/api/cron/morning`, 07:00 UTC) also checks for it. The refresh button makes a new one any time.
- **Snow & ice.** Part of the yard scene reading (`scene.snow_ice`), stored inside `scene_readings`. The Snow & ice card shows the current state and a 7-day grid.
- **Watch (`/watch`).** Package watch, leave-it-on checks, camera health, wildlife diary and what changed since yesterday, all from structured details (`insights`) returned by the same Grok call that writes each description. Tables `app_kv` (small state such as the reference view and package changes) and `timelapse_frames` are created automatically.
- **Sound plus sight.** A glass break, scream or shout event makes the app ask for a fresh snap frame; its description is attached to the audio event.
- **Activity (optional).** With `METADATA_MODE=on`, an Activity card on `/watch` shows today's counts by hour, a 7-day comparison, the longest dwell and the latest tracks in words, built from the camera's own analytics metadata (text only). Tables `scene_tracks` and `scene_hourly` are created automatically. Settings gets a **Metadata-only privacy mode** toggle, zones and optional one-snapshot rules. `GET /api/activity/export` returns the data as `agv.track.v1` or `agv.counts.v1` ([schemas](docs/metadata-schemas.md)). Tracks are kept 30 days, hourly counts 400 days.
- **Time-lapse (`/timelapse`).** One daylight frame per day within 4 hours of midday is copied under the `timelapse/` prefix. `TIMELAPSE_RETENTION_DAYS` (default 180) sets how long these copies are kept; other images are deleted after `RETENTION_DAYS` (default 7). The cleanup cron never deletes `timelapse/` keys on behalf of event retention.
