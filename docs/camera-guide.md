# Axis camera setup guide

This guide connects one Axis network camera to the app. It was written from an AXIS P3267-LVE setup. Other Axis cameras with MQTT, Object Analytics and HTTPS image recipients should follow the same steps, but menu names can differ slightly between AXIS OS versions.

Every address, password and host below is a placeholder:

| Placeholder | Meaning |
| --- | --- |
| `YOUR_APP_HOST` | Your deployed app, for example `your-project.vercel.app` or your custom domain |
| `YOUR_BROKER_HOST` | Your MQTT broker host, from the broker's overview page |
| `CAMERA_IP` | The camera's address on your LAN, for reaching its web UI only |
| `front-cam` | The default device id (`CAMERA_DEVICE_ID`). Change it everywhere if you pick another. |

**Keep secrets out of URLs, chat and logs.** Put the camera's MQTT password and the HTTPS recipient password (`SNAPSHOT_SECRET`) in your password manager and paste them straight into the camera's forms. The camera's own admin account should stay reachable on the LAN only; the app never needs it.

## How the pieces connect

- The camera opens **outbound** MQTT over TLS to the broker, and **outbound** HTTPS to the app for snapshots.
- The broker forwards event messages to the app (HTTP Server rule, see [SETUP.md](../SETUP.md#2-mqtt-broker-emqx-cloud-serverless)).
- The app asks for a fresh picture by publishing to `axis/front-cam/cmd/snap` through the broker's REST API. The camera is subscribed to that topic and uploads a JPEG.
- Nothing connects **to** the camera. No port forwarding is needed.

If the camera sits on an isolated network that can only reach one computer (a Windows PC, a Raspberry Pi or a Mac), add the optional [AgvProxy and AgvRelay](../isolated-network/README.md).

## 0. Before you start

1. Open the camera web UI at `https://CAMERA_IP` and sign in with its admin account.
2. Note the model on the device page. Update AXIS OS to the latest release if you have not.
3. Deploy the app and set up the broker first ([SETUP.md](../SETUP.md)).

## 1. Audio (microphone on, never streamed)

Skip this section if your camera has no microphone.

1. **Audio**: turn the built-in microphone on. Leave audio **streaming off**. Analytics does not need it, and the app never asks for audio.
2. **Analytics → AXIS Audio analytics**: the level graph should move when you talk nearby. A flat graph means the mic is still off.
3. Audio classification **on**: Glass break, Scream, Shout. **Off**: Speech, Human presence, Coughing fit.
4. Leave adaptive audio detection off at first.

## 2. Object Analytics

1. **Analytics → AXIS Object Analytics → Open → add scenario**: type **Object in area**, name `Yard`.
2. Object classes: humans and vehicles (cars, buses, trucks, bikes).
3. Draw the include area over the ground you care about (entry, path, driveway). People are detected at their feet.
4. Do not put a night schedule on the scenario. The app's night window and Away switch decide when to alert.
5. Skip counting, occupancy, tailgating and hard hats. Do not enable Analytics MQTT scene publishers; those streams can include faces and plates and use a lot of broker quota.

## 3. Trust the broker and turn on the MQTT client

1. Download your broker's CA certificate (for EMQX Cloud Serverless: `https://assets.emqx.com/data/emqxsl-ca.crt`).
2. **System → Security → Certificates**: add it as a **CA certificate**.
3. **System → MQTT → MQTT client**: turn it on.
4. Host `YOUR_BROKER_HOST`, protocol **MQTT over SSL**, port `8883`. Validate the server certificate and select the broker CA. ALPN empty.
5. Username `camera`, password: the MQTT user password from your broker. Client ID: for example `axis-front-cam`.
6. Clean session on, reconnect automatically on, keep alive 60, connect message off, last will off.
7. Leave **Use device topic prefix** off on every publish and subscription below.
8. Save. The status should show **connected**.
9. If port 8883 is blocked on your network, use **MQTT over WebSocket Secure**, port `8084`.

## 4. Event rules (MQTT publishes)

**System → Events → Rules → Add** for each row. Action **MQTT → Send MQTT publish message**, QoS **1**, Retain **off**, device topic prefix **off**.

| Rule | Condition | Topic | Payload |
| --- | --- | --- | --- |
| AOA human | Object Analytics: Yard, human | `axis/front-cam/event/aoa` | `{"source":"aoa","class":"human","state":"active","scenario":"yard"}` |
| AOA vehicle | Object Analytics: Yard, vehicle | `axis/front-cam/event/aoa` | `{"source":"aoa","class":"vehicle","state":"active","scenario":"yard"}` |
| Glass break | Audio analytics: Glass break | `axis/front-cam/event/audio` | `{"source":"audio","class":"glass_break","state":"active","scenario":"audio"}` |
| Scream | Audio analytics: Scream | `axis/front-cam/event/audio` | `{"source":"audio","class":"scream","state":"active","scenario":"audio"}` |
| Shout | Audio analytics: Shout | `axis/front-cam/event/audio` | `{"source":"audio","class":"shout","state":"active","scenario":"audio"}` |

- If the vehicle condition is split by type, make one rule each (car, bus, truck, bike) and put that word in `class`.
- **Wait between actions**: `00:00:30` on human and vehicle rules, `00:00:10` on audio rules.
- A rule that also fires when the object leaves can send `"state":"inactive"`. The app stores it and does not alert.

## 5. HTTPS recipients (snapshot uploads)

**System → Events → Recipients → Add**, three times. Type **HTTPS**. Username `ingest`. Password = the `SNAPSHOT_SECRET` value. Validate server certificate **on**.

| Name | URL |
| --- | --- |
| `app-event` | `https://YOUR_APP_HOST/api/ingest/snapshot?kind=event&device=front-cam` |
| `app-periodic` | `https://YOUR_APP_HOST/api/ingest/snapshot?kind=periodic&device=front-cam` |
| `app-snap` | `https://YOUR_APP_HOST/api/ingest/snapshot?kind=snap&device=front-cam` |

Do not put the secret in the URL; the app rejects it there. If the recipient form has a custom-header field, you can send `x-ingest-secret` with the `SNAPSHOT_SECRET` value instead of the password.

Using the optional relay on an isolated network? Point these three recipients at `https://RELAY_PC_IP:8443/api/ingest/snapshot?kind=...&device=front-cam` instead, and upload the relay's generated CA certificate to the camera first.

## 6. Image rules

1. **Images on detection.** Condition: the same Object Analytics or audio conditions as in step 4 (one rule per condition). Action **Send images through HTTPS** → `app-event`. Maximum images **2**. Pre/post buffer about 1 second.
2. **Every 15 minutes.** **System → Events → Schedules → Add**: name `Every 15 minutes`, type **Pulse**, repeat every 15 minutes. New rule: condition **Pulse → Every 15 minutes**; action **Send images through HTTPS** → `app-periodic`; maximum images **1**; prebuffer 0. Periodic frames are never alerts; they feed the scene descriptions, the Daily Morning Yard Report, the snow & ice log, the Watch checks and trends.
3. **Snap now subscription.** **System → MQTT → MQTT subscriptions → Add**: subscription filter `axis/front-cam/cmd/snap`, device topic prefix **off**, type **Stateless**, QoS **1**. Then a rule: condition **MQTT → Stateless**, topic `axis/front-cam/cmd/snap`; action **Send images through HTTPS** → `app-snap`; maximum images **1**; prebuffer 0.

   The app publishes `{"action":"snap","requestId":"...","at":"..."}` without the retain flag, so a reconnect does not fire an old snap.

## 7. Optional privacy masks

**Video → Privacy masks**: mask windows or areas you never want in a snapshot, such as a neighbor's window, before any image leaves the camera.

## 8. Try it

1. Sign in to the app at `https://YOUR_APP_HOST`.
2. Press **Snap now**. A fresh frame should appear within about 15 seconds with a description.
   - `no_subscriber` means the camera is not subscribed to `axis/front-cam/cmd/snap` (step 6.3), or the broker settings in Vercel are missing.
3. Walk through the analytics area. An event with a described image should appear in the timeline.
4. Wait for a periodic frame, then open the Daily Morning Yard Report, the Snow & ice card and the Watch tab.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| MQTT client not connected | Broker host, port 8883, the CA certificate selected, username and password |
| Events in broker, none in app | Broker HTTP Server rule, connector URL, `x-ingest-secret` header = `INGEST_SECRET` |
| Event in app, no image | Image rule on detection, recipient URL, recipient password = `SNAPSHOT_SECRET` |
| Snap now says `failed` | `EMQX_API_BASE`, `EMQX_API_KEY`, `EMQX_API_SECRET` in the Vercel project |
| Descriptions are plain rules | AI Gateway access and ZDR: see [README](../README.md#privacy-design) |
