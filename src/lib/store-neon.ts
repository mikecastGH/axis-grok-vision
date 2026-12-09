import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import type {
  AlertRecord,
  SceneData,
  EventFilter,
  MonitorEvent,
  PeekRequest,
  SceneHourly,
  SceneTrack,
  Settings,
  SnapRequest,
  Store,
  TimelapseFrame,
  Story,
} from "@/lib/types";
import { DEFAULT_SETTINGS } from "@/lib/store-memory";

type Sql = NeonQueryFunction<false, false>;

export async function createNeonStore(databaseUrl: string): Promise<Store> {
  const sql = neon(databaseUrl);
  await ensureSchema(sql);
  await ensureSettings(sql);
  return bind(sql);
}

async function ensureSchema(sql: Sql): Promise<void> {
  const statements = [
    `CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      topic TEXT NOT NULL,
      received_at TIMESTAMPTZ NOT NULL,
      occurred_at TIMESTAMPTZ NOT NULL,
      source TEXT NOT NULL,
      object_class TEXT,
      ai_class TEXT,
      state TEXT,
      scenario TEXT,
      kind TEXT NOT NULL,
      payload TEXT NOT NULL,
      caption TEXT,
      caption_source TEXT,
      caption_status TEXT,
      snapshot_key TEXT,
      snapshot_content_type TEXT,
      alert_status TEXT NOT NULL,
      alert_reason TEXT,
      dedupe_key TEXT UNIQUE,
      created_at TIMESTAMPTZ NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS events_occurred_idx ON events (occurred_at DESC)`,
    `CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      status TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      dedupe_key TEXT NOT NULL,
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL,
      sent_at TIMESTAMPTZ
    )`,
    `CREATE TABLE IF NOT EXISTS stories (
      id TEXT PRIMARY KEY,
      local_date TEXT NOT NULL,
      period_start TIMESTAMPTZ NOT NULL,
      period_end TIMESTAMPTZ NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      frame_event_ids TEXT NOT NULL,
      email_status TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS settings (
      id TEXT PRIMARY KEY,
      away BOOLEAN NOT NULL,
      night_start TEXT NOT NULL,
      night_end TEXT NOT NULL,
      timezone TEXT NOT NULL,
      debounce_minutes INTEGER NOT NULL,
      alert_email TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS snap_requests (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      topic TEXT NOT NULL,
      requested_at TIMESTAMPTZ NOT NULL,
      status TEXT NOT NULL,
      emqx_message_id TEXT,
      event_id TEXT,
      detail TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS app_meta (
      id TEXT PRIMARY KEY,
      demo BOOLEAN NOT NULL,
      session_version INTEGER NOT NULL DEFAULT 1
    )`,
    `CREATE TABLE IF NOT EXISTS scene_readings (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL UNIQUE,
      observed_at TIMESTAMPTZ NOT NULL,
      model TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS peek_requests (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      requested_at TIMESTAMPTZ NOT NULL,
      question TEXT,
      status TEXT NOT NULL,
      answer TEXT,
      model TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER,
      cost_usd DOUBLE PRECISION,
      frame_at TIMESTAMPTZ,
      blob_check TEXT,
      detail TEXT,
      updated_at TIMESTAMPTZ NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS app_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS timelapse_frames (
      local_date TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      snapshot_key TEXT NOT NULL,
      captured_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS scene_tracks (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      cls TEXT NOT NULL,
      cls_type TEXT NOT NULL,
      cls_score DOUBLE PRECISION,
      attrs TEXT NOT NULL,
      start_at TIMESTAMPTZ NOT NULL,
      end_at TIMESTAMPTZ NOT NULL,
      dwell_s DOUBLE PRECISION NOT NULL,
      direction TEXT NOT NULL,
      heading_deg DOUBLE PRECISION,
      zones TEXT NOT NULL,
      path TEXT NOT NULL,
      speed_min DOUBLE PRECISION,
      speed_max DOUBLE PRECISION,
      rule_hits TEXT NOT NULL,
      received_at TIMESTAMPTZ NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS scene_tracks_device_start_idx ON scene_tracks (device_id, start_at DESC)`,
    `CREATE TABLE IF NOT EXISTS scene_hourly (
      device_id TEXT NOT NULL,
      hour_start TIMESTAMPTZ NOT NULL,
      cls TEXT NOT NULL,
      zone TEXT NOT NULL,
      count INTEGER NOT NULL,
      dwell_sum DOUBLE PRECISION NOT NULL,
      dwell_max DOUBLE PRECISION NOT NULL,
      PRIMARY KEY (device_id, hour_start, cls, zone)
    )`,
    `CREATE INDEX IF NOT EXISTS peek_requests_device_idx ON peek_requests (device_id, requested_at DESC)`,
    `CREATE INDEX IF NOT EXISTS scene_readings_observed_idx ON scene_readings (observed_at DESC)`,
    `CREATE TABLE IF NOT EXISTS login_attempts (
      ip TEXT PRIMARY KEY,
      failures INTEGER NOT NULL,
      locked_until TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL
    )`,
    `ALTER TABLE app_meta ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 1`,
  ];
  for (const statement of statements) {
    await sql.query(statement);
  }
}

async function ensureSettings(sql: Sql): Promise<void> {
  const defaults = DEFAULT_SETTINGS;
  await sql`INSERT INTO settings (id, away, night_start, night_end, timezone, debounce_minutes, alert_email)
    VALUES ('default', ${defaults.away}, ${defaults.nightStart}, ${defaults.nightEnd}, ${defaults.timezone}, ${defaults.debounceMinutes}, ${defaults.alertEmail})
    ON CONFLICT (id) DO NOTHING`;
  await sql`INSERT INTO app_meta (id, demo, session_version) VALUES ('default', false, 1) ON CONFLICT (id) DO NOTHING`;
}

function bind(sql: Sql): Store {
  return {
    async getSettings() {
      const rows = await sql`SELECT * FROM settings WHERE id = 'default'`;
      return rowToSettings(rows[0]);
    },
    async updateSettings(patch) {
      const current = rowToSettings((await sql`SELECT * FROM settings WHERE id = 'default'`)[0]);
      const next = { ...current, ...patch };
      await sql`UPDATE settings SET away = ${next.away}, night_start = ${next.nightStart}, night_end = ${next.nightEnd},
        timezone = ${next.timezone}, debounce_minutes = ${next.debounceMinutes}, alert_email = ${next.alertEmail}
        WHERE id = 'default'`;
      return next;
    },
    async countEvents() {
      const rows = await sql`SELECT count(*)::int AS n FROM events`;
      return Number(rows[0]?.n ?? 0);
    },
    async insertEvent(event) {
      try {
        await sql`INSERT INTO events (
          id, device_id, topic, received_at, occurred_at, source, object_class, ai_class, state, scenario, kind,
          payload, caption, caption_source, caption_status, snapshot_key, snapshot_content_type, alert_status,
          alert_reason, dedupe_key, created_at
        ) VALUES (
          ${event.id}, ${event.deviceId}, ${event.topic}, ${event.receivedAt}, ${event.occurredAt}, ${event.source},
          ${event.objectClass}, ${event.aiClass}, ${event.state}, ${event.scenario}, ${event.kind},
          ${JSON.stringify(event.payload)}, ${event.caption}, ${event.captionSource}, ${event.captionStatus},
          ${event.snapshotKey}, ${event.snapshotContentType}, ${event.alertStatus}, ${event.alertReason},
          ${event.dedupeKey}, ${event.createdAt}
        )`;
        return "created";
      } catch (error) {
        if (isUniqueViolation(error)) return "duplicate";
        throw error;
      }
    },
    async updateEvent(id, patch) {
      const current = await this.getEvent(id);
      if (!current) return null;
      const next = { ...current, ...patch, id };
      await sql`UPDATE events SET
        device_id = ${next.deviceId}, topic = ${next.topic}, received_at = ${next.receivedAt}, occurred_at = ${next.occurredAt},
        source = ${next.source}, object_class = ${next.objectClass}, ai_class = ${next.aiClass}, state = ${next.state},
        scenario = ${next.scenario}, kind = ${next.kind}, payload = ${JSON.stringify(next.payload)}, caption = ${next.caption},
        caption_source = ${next.captionSource}, caption_status = ${next.captionStatus}, snapshot_key = ${next.snapshotKey},
        snapshot_content_type = ${next.snapshotContentType}, alert_status = ${next.alertStatus}, alert_reason = ${next.alertReason},
        dedupe_key = ${next.dedupeKey}
        WHERE id = ${id}`;
      return next;
    },
    async getEvent(id) {
      const rows = await sql`SELECT * FROM events WHERE id = ${id} LIMIT 1`;
      return rows[0] ? rowToEvent(rows[0]) : null;
    },
    async findByDedupe(key) {
      const rows = await sql`SELECT * FROM events WHERE dedupe_key = ${key} LIMIT 1`;
      return rows[0] ? rowToEvent(rows[0]) : null;
    },
    async listEvents(filter = {}) {
      const limit = filter.limit ?? 100;
      const rows = await sql`SELECT * FROM events
        WHERE (${filter.since ?? null}::timestamptz IS NULL OR occurred_at >= ${filter.since ?? null}::timestamptz)
          AND (${filter.until ?? null}::timestamptz IS NULL OR occurred_at <= ${filter.until ?? null}::timestamptz)
          AND (${filter.aiClass ?? null}::text IS NULL OR ai_class = ${filter.aiClass ?? null})
          AND (${filter.source ?? null}::text IS NULL OR source = ${filter.source ?? null})
          AND (${filter.kind ?? null}::text IS NULL OR kind = ${filter.kind ?? null})
          AND (${filter.deviceId ?? null}::text IS NULL OR device_id = ${filter.deviceId ?? null})
          AND (${filter.scenario ?? null}::text IS NULL OR scenario = ${filter.scenario ?? null})
        ORDER BY occurred_at DESC
        LIMIT ${limit}`;
      return rows.map(rowToEvent);
    },
    async findUnlinkedEvent({ deviceId, at, windowMs }) {
      return findNearest(sql, deviceId, at, windowMs, "unlinked");
    },
    async findPlaceholder({ deviceId, at, windowMs }) {
      return findNearest(sql, deviceId, at, windowMs, "placeholder");
    },
    async deleteEvent(id) {
      await sql`DELETE FROM alerts WHERE event_id = ${id}`;
      await sql`DELETE FROM events WHERE id = ${id}`;
    },
    async insertAlert(alert) {
      await sql`INSERT INTO alerts (id, event_id, channel, status, subject, body, dedupe_key, error, created_at, sent_at)
        VALUES (${alert.id}, ${alert.eventId}, ${alert.channel}, ${alert.status}, ${alert.subject}, ${alert.body},
          ${alert.dedupeKey}, ${alert.error}, ${alert.createdAt}, ${alert.sentAt})`;
    },
    async updateAlert(id, patch) {
      const rows = await sql`SELECT * FROM alerts WHERE id = ${id} LIMIT 1`;
      if (!rows[0]) return;
      const next = { ...rowToAlert(rows[0]), ...patch, id };
      await sql`UPDATE alerts SET status = ${next.status}, error = ${next.error}, sent_at = ${next.sentAt}, body = ${next.body}, subject = ${next.subject}
        WHERE id = ${id}`;
    },
    async recentAlertKeys(sinceIso) {
      const rows = await sql`SELECT dedupe_key, created_at FROM alerts
        WHERE status IN ('queued', 'sent') AND created_at >= ${sinceIso}::timestamptz`;
      return rows.map((row) => ({ key: String(row.dedupe_key), at: iso(row.created_at) }));
    },
    async alertsForEvent(eventId) {
      const rows = await sql`SELECT * FROM alerts WHERE event_id = ${eventId} ORDER BY created_at DESC`;
      return rows.map(rowToAlert);
    },
    async insertStory(story) {
      await sql`INSERT INTO stories (id, local_date, period_start, period_end, title, body, frame_event_ids, email_status, created_at)
        VALUES (${story.id}, ${story.localDate}, ${story.periodStart}, ${story.periodEnd}, ${story.title}, ${story.body},
          ${JSON.stringify(story.frameEventIds)}, ${story.emailStatus}, ${story.createdAt})`;
    },
    async latestStory() {
      const rows = await sql`SELECT * FROM stories ORDER BY created_at DESC LIMIT 1`;
      return rows[0] ? rowToStory(rows[0]) : null;
    },
    async storyForLocalDate(localDate) {
      const rows = await sql`SELECT * FROM stories WHERE local_date = ${localDate} ORDER BY created_at DESC LIMIT 1`;
      return rows[0] ? rowToStory(rows[0]) : null;
    },
    async listStories(limit = 14) {
      const rows = await sql`SELECT * FROM stories ORDER BY created_at DESC LIMIT ${limit}`;
      return rows.map(rowToStory);
    },
    async deleteStory(id) {
      await sql`DELETE FROM stories WHERE id = ${id}`;
    },
    async insertSnap(request) {
      await sql`INSERT INTO snap_requests (id, device_id, topic, requested_at, status, emqx_message_id, event_id, detail)
        VALUES (${request.id}, ${request.deviceId}, ${request.topic}, ${request.requestedAt}, ${request.status},
          ${request.emqxMessageId}, ${request.eventId}, ${request.detail})`;
    },
    async updateSnap(id, patch) {
      const rows = await sql`SELECT * FROM snap_requests WHERE id = ${id} LIMIT 1`;
      if (!rows[0]) return;
      const next = { ...rowToSnap(rows[0]), ...patch, id };
      await sql`UPDATE snap_requests SET status = ${next.status}, emqx_message_id = ${next.emqxMessageId},
        event_id = ${next.eventId}, detail = ${next.detail} WHERE id = ${id}`;
    },
    async getSnap(id) {
      const rows = await sql`SELECT * FROM snap_requests WHERE id = ${id} LIMIT 1`;
      return rows[0] ? rowToSnap(rows[0]) : null;
    },
    async insertPeek(request) {
      await sql`INSERT INTO peek_requests (id, device_id, requested_at, question, status, answer, model, input_tokens, output_tokens,
          cost_usd, frame_at, blob_check, detail, updated_at)
        VALUES (${request.id}, ${request.deviceId}, ${request.requestedAt}, ${request.question}, ${request.status}, ${request.answer},
          ${request.model}, ${request.inputTokens}, ${request.outputTokens}, ${request.costUsd}, ${request.frameAt}, ${request.blobCheck},
          ${request.detail}, ${request.updatedAt})`;
    },
    async updatePeek(id, patch) {
      const rows = await sql`SELECT * FROM peek_requests WHERE id = ${id} LIMIT 1`;
      if (!rows[0]) return;
      const next = { ...rowToPeek(rows[0]), ...patch, id };
      await sql`UPDATE peek_requests SET question = ${next.question}, status = ${next.status}, answer = ${next.answer},
        model = ${next.model}, input_tokens = ${next.inputTokens}, output_tokens = ${next.outputTokens}, cost_usd = ${next.costUsd},
        frame_at = ${next.frameAt}, blob_check = ${next.blobCheck}, detail = ${next.detail}, updated_at = ${next.updatedAt}
        WHERE id = ${id}`;
    },
    async getPeek(id) {
      const rows = await sql`SELECT * FROM peek_requests WHERE id = ${id} LIMIT 1`;
      return rows[0] ? rowToPeek(rows[0]) : null;
    },
    async claimWaitingPeek(deviceId, sinceIso) {
      const rows = await sql`UPDATE peek_requests SET status = 'describing', updated_at = ${new Date().toISOString()}
        WHERE id = (
          SELECT id FROM peek_requests
          WHERE device_id = ${deviceId} AND status = 'waiting' AND requested_at >= ${sinceIso}::timestamptz
          ORDER BY requested_at DESC LIMIT 1
        ) AND status = 'waiting'
        RETURNING *`;
      return rows[0] ? rowToPeek(rows[0]) : null;
    },
    async latestPeek(deviceId) {
      const rows = await sql`SELECT * FROM peek_requests WHERE device_id = ${deviceId} ORDER BY requested_at DESC LIMIT 1`;
      return rows[0] ? rowToPeek(rows[0]) : null;
    },
    async getKv(key) {
      const rows = await sql`SELECT value FROM app_kv WHERE key = ${key} LIMIT 1`;
      return rows[0] ? String(rows[0].value) : null;
    },
    async setKv(key, value) {
      await sql`INSERT INTO app_kv (key, value, updated_at) VALUES (${key}, ${value}, ${new Date().toISOString()})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`;
    },
    async insertSceneTrack(track) {
      const rows = await sql`INSERT INTO scene_tracks (id, device_id, cls, cls_type, cls_score, attrs, start_at, end_at, dwell_s, direction, heading_deg, zones, path, speed_min, speed_max, rule_hits, received_at)
        VALUES (${track.id}, ${track.deviceId}, ${track.cls}, ${track.clsType}, ${track.clsScore}, ${JSON.stringify(track.attrs)}, ${track.startAt}, ${track.endAt}, ${track.dwellS}, ${track.direction}, ${track.headingDeg}, ${JSON.stringify(track.zones)}, ${JSON.stringify(track.path)}, ${track.speedMin}, ${track.speedMax}, ${JSON.stringify(track.ruleHits)}, ${track.receivedAt})
        ON CONFLICT (id) DO NOTHING RETURNING id`;
      return rows.length ? "created" : "duplicate";
    },
    async listSceneTracks(deviceId, sinceIso, untilIso) {
      const until = untilIso ?? "9999-12-31T00:00:00.000Z";
      const rows = await sql`SELECT * FROM scene_tracks WHERE device_id = ${deviceId} AND start_at >= ${sinceIso}::timestamptz AND start_at < ${until}::timestamptz
        ORDER BY start_at ASC LIMIT 5000`;
      return rows.map(rowToSceneTrack);
    },
    async deleteSceneTracks(ids) {
      if (!ids.length) return 0;
      const rows = await sql`DELETE FROM scene_tracks WHERE id = ANY(${ids}) RETURNING id`;
      return rows.length;
    },
    async deleteSceneTracksOlderThan(iso) {
      const rows = await sql`DELETE FROM scene_tracks WHERE start_at < ${iso}::timestamptz RETURNING id`;
      return rows.length;
    },
    async replaceSceneHour(deviceId, hourStartIso, list) {
      await sql`DELETE FROM scene_hourly WHERE device_id = ${deviceId} AND hour_start = ${hourStartIso}::timestamptz`;
      for (const row of list) {
        await sql`INSERT INTO scene_hourly (device_id, hour_start, cls, zone, count, dwell_sum, dwell_max)
          VALUES (${row.deviceId}, ${row.hourStart}, ${row.cls}, ${row.zone}, ${row.count}, ${row.dwellSum}, ${row.dwellMax})
          ON CONFLICT (device_id, hour_start, cls, zone) DO UPDATE SET count = EXCLUDED.count, dwell_sum = EXCLUDED.dwell_sum, dwell_max = EXCLUDED.dwell_max`;
      }
    },
    async listSceneHourly(deviceId, sinceIso) {
      const rows = await sql`SELECT * FROM scene_hourly WHERE device_id = ${deviceId} AND hour_start >= ${sinceIso}::timestamptz ORDER BY hour_start ASC`;
      return rows.map(rowToSceneHourly);
    },
    async deleteSceneHourlyOlderThan(iso) {
      const rows = await sql`DELETE FROM scene_hourly WHERE hour_start < ${iso}::timestamptz RETURNING device_id`;
      return rows.length;
    },
    async listPeeks(deviceId, limit = 10) {
      const rows = await sql`SELECT * FROM peek_requests WHERE device_id = ${deviceId} ORDER BY requested_at DESC LIMIT ${limit}`;
      return rows.map(rowToPeek);
    },
    async listSnapsSince(deviceId, sinceIso) {
      const rows = await sql`SELECT * FROM snap_requests WHERE device_id = ${deviceId} AND requested_at >= ${sinceIso}::timestamptz
        ORDER BY requested_at DESC`;
      return rows.map(rowToSnap);
    },
    async upsertTimelapse(frame) {
      await sql`INSERT INTO timelapse_frames (local_date, device_id, event_id, snapshot_key, captured_at, created_at)
        VALUES (${frame.localDate}, ${frame.deviceId}, ${frame.eventId}, ${frame.snapshotKey}, ${frame.capturedAt}, ${frame.createdAt})
        ON CONFLICT (local_date) DO UPDATE SET event_id = EXCLUDED.event_id, snapshot_key = EXCLUDED.snapshot_key,
          captured_at = EXCLUDED.captured_at`;
    },
    async listTimelapse(limit = 120) {
      const rows = await sql`SELECT * FROM timelapse_frames ORDER BY local_date DESC LIMIT ${limit}`;
      return rows.map(rowToTimelapse);
    },
    async deleteTimelapseOlderThan(localDate) {
      const rows = await sql`DELETE FROM timelapse_frames WHERE local_date < ${localDate} RETURNING *`;
      return rows.map(rowToTimelapse);
    },
    async findSnapEventSince(deviceId, sinceIso) {
      const since = new Date(Date.parse(sinceIso) - 2_000).toISOString();
      const rows = await sql`SELECT * FROM events
        WHERE device_id = ${deviceId} AND kind = 'snap' AND snapshot_key IS NOT NULL AND occurred_at >= ${since}::timestamptz
        ORDER BY occurred_at ASC LIMIT 1`;
      return rows[0] ? rowToEvent(rows[0]) : null;
    },
    async deleteOlderThan(iso) {
      const rows = await sql`DELETE FROM events WHERE occurred_at < ${iso}::timestamptz RETURNING *`;
      const events = rows.map(rowToEvent);
      if (events.length) {
        for (const event of events) {
          await sql`DELETE FROM alerts WHERE event_id = ${event.id}`;
        }
      }
      const stories = await sql`DELETE FROM stories WHERE created_at < ${iso}::timestamptz RETURNING id`;
      await sql`DELETE FROM snap_requests WHERE requested_at < ${iso}::timestamptz`;
      return { events, stories: stories.length };
    },
    async getMeta() {
      const rows = await sql`SELECT demo, session_version FROM app_meta WHERE id = 'default'`;
      return { demo: Boolean(rows[0]?.demo), sessionVersion: Number(rows[0]?.session_version ?? 1) || 1 };
    },
    async setMeta(meta) {
      await sql`UPDATE app_meta SET demo = ${meta.demo}, session_version = ${meta.sessionVersion} WHERE id = 'default'`;
    },
    async bumpSessionVersion() {
      const rows = await sql`UPDATE app_meta SET session_version = session_version + 1 WHERE id = 'default' RETURNING session_version`;
      return Number(rows[0]?.session_version ?? 1);
    },
    async getLoginAttempt(ip) {
      const rows = await sql`SELECT ip, failures, locked_until FROM login_attempts WHERE ip = ${ip} LIMIT 1`;
      if (!rows[0]) return null;
      return {
        ip: String(rows[0].ip),
        failures: Number(rows[0].failures),
        lockedUntil: rows[0].locked_until ? iso(rows[0].locked_until) : null,
      };
    },
    async saveLoginAttempt(attempt) {
      await sql`INSERT INTO login_attempts (ip, failures, locked_until, updated_at)
        VALUES (${attempt.ip}, ${attempt.failures}, ${attempt.lockedUntil}, ${new Date().toISOString()})
        ON CONFLICT (ip) DO UPDATE SET failures = ${attempt.failures}, locked_until = ${attempt.lockedUntil}, updated_at = ${new Date().toISOString()}`;
    },
    async clearLoginAttempt(ip) {
      await sql`DELETE FROM login_attempts WHERE ip = ${ip}`;
    },
    async upsertScene(reading) {
      await sql`INSERT INTO scene_readings (id, event_id, observed_at, model, data, created_at)
        VALUES (${reading.id}, ${reading.eventId}, ${reading.observedAt}, ${reading.model}, ${JSON.stringify(reading.data)}, ${reading.createdAt})
        ON CONFLICT (event_id) DO UPDATE SET observed_at = EXCLUDED.observed_at, model = EXCLUDED.model, data = EXCLUDED.data`;
    },
    async listScenes(sinceIso, limit = 500) {
      const rows = await sql`SELECT * FROM scene_readings WHERE observed_at >= ${sinceIso}::timestamptz ORDER BY observed_at DESC LIMIT ${limit}`;
      return rows.map((row) => ({
        id: String(row.id),
        eventId: String(row.event_id),
        observedAt: new Date(row.observed_at as string).toISOString(),
        model: String(row.model),
        data: JSON.parse(String(row.data)) as SceneData,
        createdAt: new Date(row.created_at as string).toISOString(),
      }));
    },
    async deleteScenesOlderThan(iso) {
      const rows = await sql`DELETE FROM scene_readings WHERE observed_at < ${iso}::timestamptz RETURNING id`;
      return rows.length;
    },
    async deleteByScenario(scenario) {
      const rows = await sql`DELETE FROM events WHERE scenario = ${scenario} RETURNING *`;
      const events = rows.map(rowToEvent);
      for (const event of events) {
        await sql`DELETE FROM alerts WHERE event_id = ${event.id}`;
      }
      return events;
    },
  };
}

async function findNearest(sql: Sql, deviceId: string, at: string, windowMs: number, mode: "unlinked" | "placeholder"): Promise<MonitorEvent | null> {
  const from = new Date(Date.parse(at) - windowMs).toISOString();
  const to = new Date(Date.parse(at) + windowMs).toISOString();
  const rows =
    mode === "unlinked"
      ? await sql`SELECT * FROM events
          WHERE device_id = ${deviceId} AND kind = 'event' AND source <> 'snapshot' AND snapshot_key IS NULL
            AND occurred_at >= ${from}::timestamptz AND occurred_at <= ${to}::timestamptz`
      : await sql`SELECT * FROM events
          WHERE device_id = ${deviceId} AND source = 'snapshot' AND snapshot_key IS NOT NULL
            AND occurred_at >= ${from}::timestamptz AND occurred_at <= ${to}::timestamptz`;
  let best: MonitorEvent | null = null;
  let bestDist = Infinity;
  const target = Date.parse(at);
  for (const row of rows) {
    const event = rowToEvent(row);
    const dist = Math.abs(Date.parse(event.occurredAt) - target);
    if (dist < bestDist) {
      best = event;
      bestDist = dist;
    }
  }
  return best;
}

function rowToEvent(row: Record<string, unknown>): MonitorEvent {
  return {
    id: String(row.id),
    deviceId: String(row.device_id),
    topic: String(row.topic),
    receivedAt: iso(row.received_at),
    occurredAt: iso(row.occurred_at),
    source: String(row.source),
    objectClass: nullableString(row.object_class),
    aiClass: nullableString(row.ai_class) as MonitorEvent["aiClass"],
    state: nullableString(row.state),
    scenario: nullableString(row.scenario),
    kind: String(row.kind) as MonitorEvent["kind"],
    payload: parsePayload(row.payload),
    caption: nullableString(row.caption),
    captionSource: nullableString(row.caption_source) as MonitorEvent["captionSource"],
    captionStatus: nullableString(row.caption_status) as MonitorEvent["captionStatus"],
    snapshotKey: nullableString(row.snapshot_key),
    snapshotContentType: nullableString(row.snapshot_content_type),
    alertStatus: String(row.alert_status) as MonitorEvent["alertStatus"],
    alertReason: nullableString(row.alert_reason),
    dedupeKey: String(row.dedupe_key),
    createdAt: iso(row.created_at),
  };
}

function rowToSettings(row: Record<string, unknown> | undefined): Settings {
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    away: Boolean(row.away),
    nightStart: String(row.night_start),
    nightEnd: String(row.night_end),
    timezone: String(row.timezone),
    debounceMinutes: Number(row.debounce_minutes),
    alertEmail: String(row.alert_email ?? ""),
  };
}

function rowToAlert(row: Record<string, unknown>): AlertRecord {
  return {
    id: String(row.id),
    eventId: String(row.event_id),
    channel: String(row.channel),
    status: String(row.status) as AlertRecord["status"],
    subject: String(row.subject),
    body: String(row.body),
    dedupeKey: String(row.dedupe_key),
    error: nullableString(row.error),
    createdAt: iso(row.created_at),
    sentAt: row.sent_at ? iso(row.sent_at) : null,
  };
}

function rowToStory(row: Record<string, unknown>): Story {
  return {
    id: String(row.id),
    localDate: String(row.local_date),
    periodStart: iso(row.period_start),
    periodEnd: iso(row.period_end),
    title: String(row.title),
    body: String(row.body),
    frameEventIds: JSON.parse(String(row.frame_event_ids)) as string[],
    emailStatus: String(row.email_status) as Story["emailStatus"],
    createdAt: iso(row.created_at),
  };
}

function rowToSnap(row: Record<string, unknown>): SnapRequest {
  return {
    id: String(row.id),
    deviceId: String(row.device_id),
    topic: String(row.topic),
    requestedAt: iso(row.requested_at),
    status: String(row.status) as SnapRequest["status"],
    emqxMessageId: nullableString(row.emqx_message_id),
    eventId: nullableString(row.event_id),
    detail: nullableString(row.detail),
  };
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function nullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

function parsePayload(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === "object") return value as Record<string, unknown>;
  try {
    return JSON.parse(String(value)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function isUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  if (code === "23505") return true;
  return String(error).toLowerCase().includes("duplicate");
}

export type { EventFilter };

function rowToPeek(row: Record<string, unknown>): PeekRequest {
  const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
  return {
    id: String(row.id),
    deviceId: String(row.device_id),
    requestedAt: new Date(row.requested_at as string).toISOString(),
    question: nullableString(row.question),
    status: String(row.status) as PeekRequest["status"],
    answer: nullableString(row.answer),
    model: nullableString(row.model),
    inputTokens: num(row.input_tokens),
    outputTokens: num(row.output_tokens),
    costUsd: num(row.cost_usd),
    frameAt: row.frame_at ? new Date(row.frame_at as string).toISOString() : null,
    blobCheck: (nullableString(row.blob_check) as PeekRequest["blobCheck"]) ?? null,
    detail: nullableString(row.detail),
    updatedAt: new Date(row.updated_at as string).toISOString(),
  };
}

function rowToTimelapse(row: Record<string, unknown>): TimelapseFrame {
  return {
    localDate: String(row.local_date),
    deviceId: String(row.device_id),
    eventId: String(row.event_id),
    snapshotKey: String(row.snapshot_key),
    capturedAt: new Date(row.captured_at as string).toISOString(),
    createdAt: new Date(row.created_at as string).toISOString(),
  };
}

function parseJson<T>(value: unknown, fallback: T): T {
  try {
    return JSON.parse(String(value)) as T;
  } catch {
    return fallback;
  }
}

function rowToSceneTrack(row: Record<string, unknown>): SceneTrack {
  const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
  return {
    id: String(row.id),
    deviceId: String(row.device_id),
    cls: String(row.cls) as SceneTrack["cls"],
    clsType: String(row.cls_type),
    clsScore: num(row.cls_score),
    attrs: parseJson(row.attrs, {}),
    startAt: iso(row.start_at),
    endAt: iso(row.end_at),
    dwellS: Number(row.dwell_s),
    direction: String(row.direction),
    headingDeg: num(row.heading_deg),
    zones: parseJson(row.zones, []),
    path: parseJson(row.path, []),
    speedMin: num(row.speed_min),
    speedMax: num(row.speed_max),
    ruleHits: parseJson(row.rule_hits, []),
    receivedAt: iso(row.received_at),
  };
}

function rowToSceneHourly(row: Record<string, unknown>): SceneHourly {
  return {
    deviceId: String(row.device_id),
    hourStart: iso(row.hour_start),
    cls: String(row.cls) as SceneHourly["cls"],
    zone: String(row.zone),
    count: Number(row.count),
    dwellSum: Number(row.dwell_sum),
    dwellMax: Number(row.dwell_max),
  };
}
