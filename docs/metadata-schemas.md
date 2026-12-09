# Scene schemas: `agv.track.v1` and `agv.counts.v1`

Camera-agnostic, text-only shapes for what a camera saw. The kit stores what an Axis camera sends and exports it in these two shapes (owner-only `GET /api/activity/export`), and the scene route accepts `agv.track.v1` directly. Another camera, or an edge box that runs its own detector, can produce them without knowing anything about Axis topics, and a future live scene model (a "digital twin" of what is in view) can consume them without knowing about this app.

**There is no field for a plate, a face, an image or an identity, and the code refuses them.** Any key matching `plate`, `licence`/`license`, `image`, `face`, `crop`, `snapshot`, `thumbnail`, `portrait`, `identity`, `identif…`, `biometric`, or a key named `data`, anywhere in a message, makes the app reject the whole message (HTTP 400) and store nothing. The same check runs on everything the export route emits. Coordinates are normalized, so a record says nothing about where the camera is.

## `agv.track.v1`

One object that was seen (a person, vehicle or bike), after its track ended.

```json
{
  "v": "agv.track.v1",
  "device": "front-cam",
  "track_id": "test-0b6c1f1e-2f0e-4b77-9d0c-1b0f6b8a9c11",
  "cls": "person",
  "cls_score": 0.82,
  "attrs": { "upper": ["black", "gray"], "lower": ["beige"], "carries_bag": true },
  "start": "2026-01-01T12:00:00.000Z",
  "end": "2026-01-01T12:00:20.000Z",
  "dwell_s": 20,
  "path": [
    { "t": "2026-01-01T12:00:00.000Z", "x": 0.15, "y": 0.65, "w": 0.1, "h": 0.25 },
    { "t": "2026-01-01T12:00:20.000Z", "x": 0.75, "y": 0.75, "w": 0.1, "h": 0.25 }
  ],
  "dir": { "heading_deg": 9, "label": "left to right", "toward": null },
  "zones": [{ "id": "yard", "enter": "2026-01-01T12:00:00.000Z", "exit": "2026-01-01T12:00:20.000Z" }],
  "speed": { "min": 0.4, "max": 1.6 }
}
```

| Field | Meaning |
| --- | --- |
| `v` | Always `"agv.track.v1"`. |
| `device` | Device id (letters, digits, `-`, `_`). |
| `track_id` | 1-64 letters, digits or dashes. Sending the same id again is a no-op. |
| `cls` | `person`, `vehicle` or `bike`. Anything else is ignored. |
| `cls_score` | Detector confidence 0-1, or `null`. |
| `attrs` | People: `upper` and `lower` clothing colors, `carries_bag`. Vehicles and bikes: `colors`. Up to two lowercase color names each. |
| `start`, `end`, `dwell_s` | ISO times and seconds in view (capped at 900). |
| `path` | Up to 8 samples of the feet point (`x`, `y`) and box size (`w`, `h`), all 0-1 with the origin top-left. Inputs may have up to 64 samples; the app keeps 8. |
| `dir` | Computed by the app from the path: `label` (`left to right`, `right to left`, `toward the camera`, `away from the camera`, `stayed put`, `lingered`, `unknown`), `heading_deg`, and `toward` (`true` toward the camera, `false` away, `null` otherwise). |
| `zones` | Zones the path entered, with the first and last sample time inside. Zones are polygons in normalized coordinates set in the app; they are recomputed on ingest. |
| `speed` | Minimum and maximum speed if the camera reports it, else `null`. |

Send it to `POST /api/ingest/scene` with the same `x-ingest-secret` as the other ingest routes, either bare or wrapped as `{"topic": "axis/DEVICE/scene/track", "payload": {...}}`. Time must be within 6 hours in the past and 10 minutes ahead.

## `agv.counts.v1`

Counts and dwell for one time bucket, class and zone. The export route builds these from hourly buckets (`bucket_s` is 3600); the zone `"all"` means any zone.

```json
{
  "v": "agv.counts.v1",
  "device": "front-cam",
  "bucket_start": "2026-01-01T12:00:00.000Z",
  "bucket_s": 3600,
  "zone": "all",
  "cls": "person",
  "count": 3,
  "in": null,
  "out": null,
  "dwell_avg": 14.2,
  "dwell_max": 31
}
```

`in` and `out` are for line-crossing counts. The kit does not derive them from tracks, so they are `null` unless a source provides them; nothing is invented.

## Code

- Types, converters and validator: [`src/lib/agv-schema.ts`](../src/lib/agv-schema.ts)
- Blocked-field check and the `agv.track.v1` parser: [`src/lib/tracks.ts`](../src/lib/tracks.ts)
- Tests: [`tests/agv-schema.test.ts`](../tests/agv-schema.test.ts), [`tests/tracks.test.ts`](../tests/tracks.test.ts)
