-- Applied automatically on startup when DATABASE_URL is set.
-- Kept here so the shape of the database is visible.

CREATE TABLE IF NOT EXISTS events (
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
);

CREATE INDEX IF NOT EXISTS events_occurred_idx ON events (occurred_at DESC);

CREATE TABLE IF NOT EXISTS alerts (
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
);

CREATE TABLE IF NOT EXISTS stories (
  id TEXT PRIMARY KEY,
  local_date TEXT NOT NULL,
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  frame_event_ids TEXT NOT NULL,
  email_status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  id TEXT PRIMARY KEY,
  away BOOLEAN NOT NULL,
  night_start TEXT NOT NULL,
  night_end TEXT NOT NULL,
  timezone TEXT NOT NULL,
  debounce_minutes INTEGER NOT NULL,
  alert_email TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS snap_requests (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL,
  emqx_message_id TEXT,
  event_id TEXT,
  detail TEXT
);

CREATE TABLE IF NOT EXISTS app_meta (
  id TEXT PRIMARY KEY,
  demo BOOLEAN NOT NULL,
  session_version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS login_attempts (
  ip TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS scene_readings (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  observed_at TIMESTAMPTZ NOT NULL,
  model TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS scene_readings_observed_idx ON scene_readings (observed_at DESC);

CREATE TABLE IF NOT EXISTS peek_requests (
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
);

CREATE INDEX IF NOT EXISTS peek_requests_device_idx ON peek_requests (device_id, requested_at DESC);

CREATE TABLE IF NOT EXISTS app_kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS timelapse_frames (
  local_date TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  snapshot_key TEXT NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

-- Camera analytics metadata (METADATA_MODE=on). Text only: no images, plates, faces or identities.
-- Created automatically at startup by the Neon store; kept here so the shape is visible.
CREATE TABLE IF NOT EXISTS scene_tracks (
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
);
CREATE INDEX IF NOT EXISTS scene_tracks_device_start_idx ON scene_tracks (device_id, start_at DESC);

CREATE TABLE IF NOT EXISTS scene_hourly (
  device_id TEXT NOT NULL,
  hour_start TIMESTAMPTZ NOT NULL,
  cls TEXT NOT NULL,
  zone TEXT NOT NULL,
  count INTEGER NOT NULL,
  dwell_sum DOUBLE PRECISION NOT NULL,
  dwell_max DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (device_id, hour_start, cls, zone)
);
