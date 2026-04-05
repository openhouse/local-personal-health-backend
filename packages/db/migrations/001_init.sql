PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;

CREATE TABLE IF NOT EXISTS source_accounts (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  account_ref TEXT,
  access_token TEXT,
  refresh_token TEXT,
  token_expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  source_device_id TEXT,
  name TEXT,
  type TEXT,
  meta_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ingestion_runs (
  id INTEGER PRIMARY KEY,
  run_type TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  summary_json TEXT
);

CREATE TABLE IF NOT EXISTS job_runs (
  id INTEGER PRIMARY KEY,
  job_name TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  details_json TEXT
);

CREATE TABLE IF NOT EXISTS scheduled_jobs (
  id INTEGER PRIMARY KEY,
  job_name TEXT NOT NULL UNIQUE,
  cron_expr TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS job_locks (
  lock_name TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  expires_at TEXT
);

CREATE TABLE IF NOT EXISTS sync_cursors (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  cursor_key TEXT NOT NULL,
  cursor_value TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(source_app, cursor_key)
);

CREATE TABLE IF NOT EXISTS raw_artifacts (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  source_surface TEXT NOT NULL,
  capture_method TEXT NOT NULL,
  capture_confidence REAL,
  captured_at TEXT NOT NULL,
  artifact_type TEXT NOT NULL,
  artifact_path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  content_mime TEXT,
  meta_json TEXT,
  period_start TEXT,
  period_end TEXT,
  source_ref TEXT,
  ingestion_run_id INTEGER,
  UNIQUE(content_hash),
  FOREIGN KEY(ingestion_run_id) REFERENCES ingestion_runs(id)
);

CREATE TABLE IF NOT EXISTS card_snapshots (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  source_surface TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  card_key TEXT NOT NULL,
  title TEXT,
  status_label TEXT,
  summary_text TEXT,
  summary_json TEXT,
  raw_artifact_id INTEGER NOT NULL,
  FOREIGN KEY(raw_artifact_id) REFERENCES raw_artifacts(id)
);

CREATE TABLE IF NOT EXISTS semantic_snapshots (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  source_surface TEXT NOT NULL,
  capture_method TEXT NOT NULL,
  capture_confidence REAL,
  screen_name TEXT,
  observed_at TEXT NOT NULL,
  reported_as_of TEXT,
  stale_after TEXT,
  payload_json TEXT NOT NULL,
  extraction_version TEXT,
  raw_artifact_id INTEGER NOT NULL,
  FOREIGN KEY(raw_artifact_id) REFERENCES raw_artifacts(id)
);

CREATE TABLE IF NOT EXISTS source_observations (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  source_surface TEXT NOT NULL,
  capture_method TEXT NOT NULL,
  capture_confidence REAL,
  source_entity_type TEXT,
  source_metric_key TEXT NOT NULL,
  source_record_id TEXT,
  device_id INTEGER,
  observed_at TEXT NOT NULL,
  start_at TEXT,
  end_at TEXT,
  reported_as_of TEXT,
  target_at TEXT,
  freshness_ttl_seconds INTEGER,
  value_number REAL,
  value_text TEXT,
  value_duration_seconds INTEGER,
  value_json TEXT,
  unit TEXT,
  import_fingerprint TEXT UNIQUE,
  raw_artifact_id INTEGER NOT NULL,
  card_snapshot_id INTEGER,
  semantic_snapshot_id INTEGER,
  FOREIGN KEY(device_id) REFERENCES devices(id),
  FOREIGN KEY(raw_artifact_id) REFERENCES raw_artifacts(id),
  FOREIGN KEY(card_snapshot_id) REFERENCES card_snapshots(id),
  FOREIGN KEY(semantic_snapshot_id) REFERENCES semantic_snapshots(id)
);

CREATE TABLE IF NOT EXISTS metric_definitions (
  id INTEGER PRIMARY KEY,
  metric_key TEXT NOT NULL UNIQUE,
  metric_family TEXT NOT NULL,
  metric_shape TEXT NOT NULL,
  canonical_unit TEXT
);

CREATE TABLE IF NOT EXISTS normalized_observations (
  id INTEGER PRIMARY KEY,
  metric_id INTEGER NOT NULL,
  observed_at TEXT NOT NULL,
  start_at TEXT,
  end_at TEXT,
  as_of_at TEXT,
  numeric_value REAL,
  text_value TEXT,
  duration_seconds INTEGER,
  target_at TEXT,
  canonical_unit TEXT,
  source_observation_id INTEGER NOT NULL UNIQUE,
  quality_flag TEXT,
  dedupe_group_id TEXT,
  is_stale INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(metric_id) REFERENCES metric_definitions(id),
  FOREIGN KEY(source_observation_id) REFERENCES source_observations(id)
);

CREATE TABLE IF NOT EXISTS interpretation_snapshots (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  source_surface TEXT,
  capture_method TEXT,
  metric_family TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  label TEXT,
  score_value REAL,
  score_unit TEXT,
  source_context TEXT,
  raw_artifact_id INTEGER,
  card_snapshot_id INTEGER,
  semantic_snapshot_id INTEGER,
  linked_observation_id INTEGER,
  FOREIGN KEY(raw_artifact_id) REFERENCES raw_artifacts(id),
  FOREIGN KEY(card_snapshot_id) REFERENCES card_snapshots(id),
  FOREIGN KEY(semantic_snapshot_id) REFERENCES semantic_snapshots(id),
  FOREIGN KEY(linked_observation_id) REFERENCES source_observations(id)
);

CREATE TABLE IF NOT EXISTS target_snapshots (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  source_surface TEXT NOT NULL,
  metric_family TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  target_label TEXT,
  remaining_seconds INTEGER,
  target_at TEXT,
  target_min_value REAL,
  target_max_value REAL,
  target_unit TEXT,
  status_label TEXT,
  recommendation_text TEXT,
  raw_artifact_id INTEGER,
  card_snapshot_id INTEGER,
  linked_observation_id INTEGER,
  FOREIGN KEY(raw_artifact_id) REFERENCES raw_artifacts(id),
  FOREIGN KEY(card_snapshot_id) REFERENCES card_snapshots(id),
  FOREIGN KEY(linked_observation_id) REFERENCES source_observations(id)
);

CREATE TABLE IF NOT EXISTS range_sets (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  source_surface TEXT NOT NULL,
  metric_family TEXT NOT NULL,
  context_name TEXT,
  range_type TEXT,
  valid_from TEXT,
  valid_to TEXT,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS range_bands (
  id INTEGER PRIMARY KEY,
  range_set_id INTEGER NOT NULL,
  label TEXT NOT NULL,
  min_value REAL,
  max_value REAL,
  unit TEXT,
  inclusive_min INTEGER NOT NULL DEFAULT 1,
  inclusive_max INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL,
  color_hint TEXT,
  FOREIGN KEY(range_set_id) REFERENCES range_sets(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS assessments (
  id INTEGER PRIMARY KEY,
  observation_id INTEGER,
  interpretation_snapshot_id INTEGER,
  target_snapshot_id INTEGER,
  range_set_id INTEGER,
  matched_range_band_id INTEGER,
  standing_label TEXT,
  standing_numeric_value REAL,
  delta_to_target REAL,
  explanation TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(observation_id) REFERENCES source_observations(id),
  FOREIGN KEY(interpretation_snapshot_id) REFERENCES interpretation_snapshots(id),
  FOREIGN KEY(target_snapshot_id) REFERENCES target_snapshots(id),
  FOREIGN KEY(range_set_id) REFERENCES range_sets(id),
  FOREIGN KEY(matched_range_band_id) REFERENCES range_bands(id)
);

CREATE TABLE IF NOT EXISTS capture_attempts (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  attempted_at TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT,
  raw_artifact_id INTEGER,
  FOREIGN KEY(raw_artifact_id) REFERENCES raw_artifacts(id)
);

CREATE TABLE IF NOT EXISTS workouts (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  source_record_id TEXT,
  started_at TEXT,
  ended_at TEXT,
  duration_seconds INTEGER,
  distance_meters REAL,
  avg_hr REAL,
  elev_gain_m REAL,
  raw_artifact_id INTEGER,
  UNIQUE(source_app, source_record_id),
  FOREIGN KEY(raw_artifact_id) REFERENCES raw_artifacts(id)
);

CREATE TABLE IF NOT EXISTS workout_laps (
  id INTEGER PRIMARY KEY,
  workout_id INTEGER NOT NULL,
  lap_index INTEGER NOT NULL,
  duration_seconds INTEGER,
  distance_meters REAL,
  avg_hr REAL,
  FOREIGN KEY(workout_id) REFERENCES workouts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workout_points (
  id INTEGER PRIMARY KEY,
  workout_id INTEGER NOT NULL,
  point_time TEXT,
  lat REAL,
  lon REAL,
  altitude_m REAL,
  hr REAL,
  pace REAL,
  FOREIGN KEY(workout_id) REFERENCES workouts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sleep_sessions (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  start_at TEXT,
  end_at TEXT,
  duration_seconds INTEGER,
  quality_label TEXT,
  raw_artifact_id INTEGER,
  FOREIGN KEY(raw_artifact_id) REFERENCES raw_artifacts(id)
);

CREATE TABLE IF NOT EXISTS body_composition_samples (
  id INTEGER PRIMARY KEY,
  observed_at TEXT NOT NULL,
  weight_kg REAL,
  body_fat_pct REAL,
  lean_mass_pct REAL,
  source_observation_id INTEGER,
  FOREIGN KEY(source_observation_id) REFERENCES source_observations(id)
);

CREATE TABLE IF NOT EXISTS source_staleness (
  id INTEGER PRIMARY KEY,
  source_app TEXT NOT NULL,
  source_surface TEXT NOT NULL,
  metric_family TEXT,
  last_observed_at TEXT,
  stale_after TEXT,
  is_stale INTEGER NOT NULL,
  detail_json TEXT,
  UNIQUE(source_app, source_surface, metric_family)
);

CREATE TABLE IF NOT EXISTS sync_reports (
  id INTEGER PRIMARY KEY,
  job_run_id INTEGER,
  reported_at TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  FOREIGN KEY(job_run_id) REFERENCES job_runs(id)
);

CREATE INDEX IF NOT EXISTS idx_source_obs_metric_time ON source_observations(source_metric_key, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_normalized_metric_time ON normalized_observations(metric_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_interp_metric_time ON interpretation_snapshots(metric_family, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_target_metric_time ON target_snapshots(metric_family, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_assessment_obs ON assessments(observation_id);
