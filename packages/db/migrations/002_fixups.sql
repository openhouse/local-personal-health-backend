-- raw artifact provenance: allow multiple rows with same content_hash
CREATE TABLE IF NOT EXISTS _tmp_raw_artifacts AS SELECT * FROM raw_artifacts WHERE 0;

-- SQLite doesn't support dropping unique constraint directly in-place. Rebuild table.
CREATE TABLE IF NOT EXISTS raw_artifacts_new (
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
  FOREIGN KEY(ingestion_run_id) REFERENCES ingestion_runs(id)
);

INSERT INTO raw_artifacts_new SELECT * FROM raw_artifacts;
DROP TABLE raw_artifacts;
ALTER TABLE raw_artifacts_new RENAME TO raw_artifacts;

CREATE INDEX IF NOT EXISTS idx_raw_artifacts_hash ON raw_artifacts(content_hash);

ALTER TABLE range_sets ADD COLUMN signature TEXT;
CREATE INDEX IF NOT EXISTS idx_range_sets_signature ON range_sets(metric_family, context_name, signature);

ALTER TABLE assessments ADD COLUMN normalized_observation_id INTEGER REFERENCES normalized_observations(id);
ALTER TABLE assessments ADD COLUMN import_fingerprint TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_assessments_import_fp ON assessments(import_fingerprint);

ALTER TABLE interpretation_snapshots ADD COLUMN import_fingerprint TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_interp_import_fp ON interpretation_snapshots(import_fingerprint);

ALTER TABLE target_snapshots ADD COLUMN import_fingerprint TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_target_import_fp ON target_snapshots(import_fingerprint);

ALTER TABLE semantic_snapshots ADD COLUMN import_fingerprint TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_semantic_import_fp ON semantic_snapshots(import_fingerprint);

ALTER TABLE card_snapshots ADD COLUMN import_fingerprint TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_card_import_fp ON card_snapshots(import_fingerprint);

ALTER TABLE body_composition_samples ADD COLUMN source_app TEXT;
ALTER TABLE body_composition_samples ADD COLUMN source_surface TEXT;
ALTER TABLE body_composition_samples ADD COLUMN raw_artifact_id INTEGER REFERENCES raw_artifacts(id);
ALTER TABLE body_composition_samples ADD COLUMN sample_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_body_sample_key ON body_composition_samples(sample_key);

ALTER TABLE sleep_sessions ADD COLUMN sample_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_sleep_sample_key ON sleep_sessions(sample_key);

ALTER TABLE source_staleness ADD COLUMN last_seen_at TEXT;
