export const AI_CLASSES = ["person", "vehicle", "animal", "delivery", "nothing"] as const;
export type AiClass = (typeof AI_CLASSES)[number];

export type EventKind = "event" | "periodic" | "snap";
export type AlertStatus =
  | "pending"
  | "queued"
  | "sent"
  | "suppressed"
  | "debounced"
  | "failed"
  | "none";
export type CaptionSource = "model" | "mock" | "seed";
export type CaptionStatus = "pending" | "ready" | "skipped";

export type MonitorEvent = {
  id: string;
  deviceId: string;
  topic: string;
  receivedAt: string;
  occurredAt: string;
  source: string;
  objectClass: string | null;
  aiClass: AiClass | null;
  state: string | null;
  scenario: string | null;
  kind: EventKind;
  payload: Record<string, unknown>;
  caption: string | null;
  captionSource: CaptionSource | null;
  captionStatus: CaptionStatus | null;
  snapshotKey: string | null;
  snapshotContentType: string | null;
  alertStatus: AlertStatus;
  alertReason: string | null;
  dedupeKey: string;
  createdAt: string;
};

export type AlertRecord = {
  id: string;
  eventId: string;
  channel: string;
  status: "queued" | "sent" | "failed" | "skipped";
  subject: string;
  body: string;
  dedupeKey: string;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
};

export type Story = {
  id: string;
  localDate: string;
  periodStart: string;
  periodEnd: string;
  title: string;
  body: string;
  frameEventIds: string[];
  emailStatus: "queued" | "sent" | "skipped";
  createdAt: string;
};

export type Settings = {
  away: boolean;
  nightStart: string;
  nightEnd: string;
  timezone: string;
  debounceMinutes: number;
  alertEmail: string;
};

export type PeekStatus = "waiting" | "describing" | "ready" | "failed" | "no_frame" | "ai_off";

/** One owner Peek. The image is never stored; only the text answer is kept. */
export type PeekRequest = {
  id: string;
  deviceId: string;
  requestedAt: string;
  question: string | null;
  status: PeekStatus;
  answer: string | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Cost in USD as reported by AI Gateway metadata, when present. */
  costUsd: number | null;
  frameAt: string | null;
  /** Result of checking that the peek frame is not in Blob storage. */
  blobCheck: "not_stored" | "deleted" | "still_present" | "unknown" | null;
  detail: string | null;
  updatedAt: string;
};

export type SnapRequest = {
  id: string;
  deviceId: string;
  topic: string;
  requestedAt: string;
  status: "pending" | "published" | "no_subscriber" | "ready" | "failed";
  emqxMessageId: string | null;
  eventId: string | null;
  detail: string | null;
};

export type StoreMeta = {
  demo: boolean;
  sessionVersion: number;
};

export type LoginAttempt = {
  ip: string;
  failures: number;
  lockedUntil: string | null;
};

export type SceneField = { value: string; confidence: "low" | "medium" | "high" };

/** One structured reading of the yard from a daylight frame. Describes the scene only, never people. */
export type SceneData = {
  sky: SceneField;
  light: SceneField;
  lawn: SceneField;
  leaves: SceneField;
  snow: SceneField;
  walkway: SceneField;
  plants: SceneField;
  notable: string;
  /** Snow and ice log (added v6). Missing on readings saved before v6. */
  snow_ice?: SnowIceData | null;
};

export type SnowCover = "none" | "trace" | "partial" | "full";
export type IceRisk = "none" | "possible" | "likely";

/** Snow and ice reading from one frame. Depth is daylight-only and null when it cannot be judged. */
export type SnowIceData = {
  snow_cover: SceneField & { value: SnowCover };
  est_snow_depth_in: { value: number | null; confidence: SceneField["confidence"] };
  ice_risk: { value: IceRisk; confidence: SceneField["confidence"]; why: string };
  walkway_cleared: { value: boolean | null; confidence: SceneField["confidence"] };
  plow_or_shovel_seen: boolean | null;
  shovel_needed: boolean;
  /** Lighting of the frame this reading came from, so night/IR limits can be shown. */
  lighting?: "day" | "dusk_or_dawn" | "night_or_ir";
};

export type SceneReading = {
  id: string;
  eventId: string;
  observedAt: string;
  model: string;
  data: SceneData;
  createdAt: string;
};

export type StoreData = {
  scenes?: SceneReading[];
  events: MonitorEvent[];
  alerts: AlertRecord[];
  stories: Story[];
  settings: Settings;
  snaps: SnapRequest[];
  peeks?: PeekRequest[];
  meta: StoreMeta;
  loginAttempts: LoginAttempt[];
};

export type EventFilter = {
  since?: string;
  until?: string;
  aiClass?: string;
  source?: string;
  kind?: string;
  deviceId?: string;
  scenario?: string;
  limit?: number;
};

export interface Store {
  getSettings(): Promise<Settings>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;
  countEvents(): Promise<number>;
  insertEvent(event: MonitorEvent): Promise<"created" | "duplicate">;
  updateEvent(id: string, patch: Partial<MonitorEvent>): Promise<MonitorEvent | null>;
  getEvent(id: string): Promise<MonitorEvent | null>;
  findByDedupe(key: string): Promise<MonitorEvent | null>;
  listEvents(filter?: EventFilter): Promise<MonitorEvent[]>;
  findUnlinkedEvent(input: {
    deviceId: string;
    at: string;
    windowMs: number;
  }): Promise<MonitorEvent | null>;
  findPlaceholder(input: {
    deviceId: string;
    at: string;
    windowMs: number;
  }): Promise<MonitorEvent | null>;
  deleteEvent(id: string): Promise<void>;
  insertAlert(alert: AlertRecord): Promise<void>;
  updateAlert(id: string, patch: Partial<AlertRecord>): Promise<void>;
  recentAlertKeys(sinceIso: string): Promise<{ key: string; at: string }[]>;
  alertsForEvent(eventId: string): Promise<AlertRecord[]>;
  insertStory(story: Story): Promise<void>;
  latestStory(): Promise<Story | null>;
  storyForLocalDate(localDate: string): Promise<Story | null>;
  listStories(limit?: number): Promise<Story[]>;
  deleteStory(id: string): Promise<void>;
  insertSnap(request: SnapRequest): Promise<void>;
  updateSnap(id: string, patch: Partial<SnapRequest>): Promise<void>;
  getSnap(id: string): Promise<SnapRequest | null>;
  insertPeek(request: PeekRequest): Promise<void>;
  updatePeek(id: string, patch: Partial<PeekRequest>): Promise<void>;
  getPeek(id: string): Promise<PeekRequest | null>;
  /** Atomically move the newest waiting peek for a device (requested at or after `sinceIso`) to "describing". */
  claimWaitingPeek(deviceId: string, sinceIso: string): Promise<PeekRequest | null>;
  latestPeek(deviceId: string): Promise<PeekRequest | null>;
  findSnapEventSince(deviceId: string, sinceIso: string): Promise<MonitorEvent | null>;
  deleteOlderThan(iso: string): Promise<{ events: MonitorEvent[]; stories: number }>;
  getMeta(): Promise<StoreMeta>;
  setMeta(meta: StoreMeta): Promise<void>;
  bumpSessionVersion(): Promise<number>;
  getLoginAttempt(ip: string): Promise<LoginAttempt | null>;
  saveLoginAttempt(attempt: LoginAttempt): Promise<void>;
  clearLoginAttempt(ip: string): Promise<void>;
  deleteByScenario(scenario: string): Promise<MonitorEvent[]>;
  /** One reading per snapshot event. A second write for the same event replaces the first. */
  upsertScene(reading: SceneReading): Promise<void>;
  listScenes(sinceIso: string, limit?: number): Promise<SceneReading[]>;
  deleteScenesOlderThan(iso: string): Promise<number>;
  /** Small key/value store for app state (e.g. camera reference view, pending sight requests). */
  getKv(key: string): Promise<string | null>;
  setKv(key: string, value: string): Promise<void>;
  /** Camera object tracks (text metadata only). A repeat of the same track id is skipped. */
  insertSceneTrack(track: SceneTrack): Promise<"created" | "duplicate">;
  listSceneTracks(deviceId: string, sinceIso: string, untilIso?: string): Promise<SceneTrack[]>;
  deleteSceneTracks(ids: string[]): Promise<number>;
  deleteSceneTracksOlderThan(iso: string): Promise<number>;
  /** Replace every hourly bucket row for one device and hour. */
  replaceSceneHour(deviceId: string, hourStartIso: string, rows: SceneHourly[]): Promise<void>;
  listSceneHourly(deviceId: string, sinceIso: string): Promise<SceneHourly[]>;
  deleteSceneHourlyOlderThan(iso: string): Promise<number>;
  listPeeks(deviceId: string, limit?: number): Promise<PeekRequest[]>;
  /** Snap requests for a device requested at or after `sinceIso`, newest first. */
  listSnapsSince(deviceId: string, sinceIso: string): Promise<SnapRequest[]>;
  upsertTimelapse(frame: TimelapseFrame): Promise<void>;
  listTimelapse(limit?: number): Promise<TimelapseFrame[]>;
  deleteTimelapseOlderThan(localDate: string): Promise<TimelapseFrame[]>;
}

/** One daylight frame per local day kept for the seasonal time-lapse. */
export type TimelapseFrame = {
  localDate: string;
  deviceId: string;
  eventId: string;
  snapshotKey: string;
  capturedAt: string;
  createdAt: string;
};

export type SceneTrackClass = "person" | "vehicle" | "bike";

/**
 * One object track from the camera's analytics metadata. Text only: class, colors, position over
 * time, direction, dwell and zones. Never an image, plate, face or identity.
 */
export type SceneTrack = {
  id: string;
  deviceId: string;
  cls: SceneTrackClass;
  /** Camera class name, lower case (human, car, truck, bus, bike, vehicle). */
  clsType: string;
  clsScore: number | null;
  attrs: { colors?: string[]; upper?: string[]; lower?: string[]; carriesBag?: boolean };
  startAt: string;
  endAt: string;
  dwellS: number;
  /** Plain direction, e.g. "left to right", "toward the camera", "stayed put". */
  direction: string;
  headingDeg: number | null;
  zones: string[];
  /** Up to 8 normalized samples: t = ISO time, x/y = feet point (0-1), w/h = box size (0-1). */
  path: { t: string; x: number; y: number; w: number; h: number }[];
  speedMin: number | null;
  speedMax: number | null;
  ruleHits: string[];
  receivedAt: string;
};

/** Hourly bucket for counts and dwell, per class and zone ("all" = any zone). */
export type SceneHourly = {
  deviceId: string;
  hourStart: string;
  cls: SceneTrackClass;
  zone: string;
  count: number;
  dwellSum: number;
  dwellMax: number;
};
