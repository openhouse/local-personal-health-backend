import { DB } from '../../db/src/db';

export function getLatestAssessment(db: DB, metricFamily: string) {
  return db.prepare(`
    SELECT
      a.id,
      a.standing_label,
      a.standing_numeric_value,
      so.source_app,
      so.source_surface,
      so.capture_method,
      so.observed_at,
      so.value_number as raw_value_number,
      so.value_duration_seconds as raw_value_duration_seconds,
      no.numeric_value as normalized_numeric_value,
      no.duration_seconds as normalized_duration_seconds,
      i.label as interpretation_label,
      rb.label as matched_band_label,
      rs.context_name as range_context,
      so.raw_artifact_id
    FROM assessments a
    JOIN source_observations so ON so.id = a.observation_id
    LEFT JOIN normalized_observations no ON no.id = a.normalized_observation_id
    LEFT JOIN interpretation_snapshots i ON i.id = a.interpretation_snapshot_id
    LEFT JOIN range_bands rb ON rb.id = a.matched_range_band_id
    LEFT JOIN range_sets rs ON rs.id = a.range_set_id
    WHERE so.source_metric_key = ?
    ORDER BY so.observed_at DESC LIMIT 1
  `).get(metricFamily);
}

export function getRanges(db: DB, metricFamily: string) {
  const sets = db.prepare('SELECT * FROM range_sets WHERE metric_family = ? ORDER BY id DESC').all(metricFamily);
  return sets.map((set: any) => ({
    ...set,
    bands: db.prepare('SELECT * FROM range_bands WHERE range_set_id = ? ORDER BY sort_order').all(set.id)
  }));
}

export function getMetricHistory(db: DB, metricKeyOrId: string | number) {
  const isNum = typeof metricKeyOrId === 'number' || /^\d+$/.test(String(metricKeyOrId));
  if (isNum) {
    return db.prepare('SELECT * FROM normalized_observations WHERE metric_id = ? ORDER BY observed_at DESC').all(Number(metricKeyOrId));
  }
  return db.prepare(`
    SELECT no.*
    FROM normalized_observations no
    JOIN metric_definitions md ON md.id = no.metric_id
    WHERE md.metric_key = ? OR md.metric_family = ?
    ORDER BY no.observed_at DESC
  `).all(String(metricKeyOrId), String(metricKeyOrId));
}

export function getLatestJobRuns(db: DB, limit = 10) {
  return db.prepare('SELECT * FROM job_runs ORDER BY started_at DESC LIMIT ?').all(limit);
}

export function getStaleness(db: DB) {
  return db.prepare('SELECT source_app, source_surface, last_seen_at, stale_after, is_stale, detail_json FROM source_staleness ORDER BY source_app, source_surface').all();
}

export function getDashboardRecovery(db: DB) {
  return db.prepare(`
    SELECT
      t.metric_family,
      t.observed_at,
      t.remaining_seconds as remaining_seconds_at_capture,
      t.target_at,
      t.status_label,
      t.source_app,
      t.source_surface,
      so.capture_method,
      t.raw_artifact_id,
      COALESCE(no.is_stale, CASE WHEN datetime(t.target_at) < datetime('now') THEN 1 ELSE 0 END) as is_stale,
      rb.label as matched_band_label
    FROM target_snapshots t
    LEFT JOIN source_observations so ON so.id = t.linked_observation_id
    LEFT JOIN normalized_observations no ON no.source_observation_id = so.id
    LEFT JOIN assessments a ON a.target_snapshot_id = t.id
    LEFT JOIN range_bands rb ON rb.id = a.matched_range_band_id
    WHERE t.metric_family = 'recovery_hours_remaining'
    ORDER BY t.observed_at DESC
    LIMIT 1
  `).get();
}

export function getDashboardTrainingStatus(db: DB) {
  return db.prepare(`
    SELECT
      so.value_number as intensity_trend_pct,
      i.label as status_label,
      rb.label as matched_band_label,
      so.source_app,
      so.source_surface,
      so.capture_method,
      so.raw_artifact_id,
      so.observed_at
    FROM source_observations so
    LEFT JOIN interpretation_snapshots i ON i.linked_observation_id = so.id
    LEFT JOIN assessments a ON a.observation_id = so.id
    LEFT JOIN range_bands rb ON rb.id = a.matched_range_band_id
    WHERE so.source_metric_key = 'intensity_trend_pct'
    ORDER BY so.observed_at DESC
    LIMIT 1
  `).get();
}

export function getBodyCompositionLatest(db: DB) {
  return db.prepare('SELECT * FROM body_composition_samples ORDER BY observed_at DESC LIMIT 1').get();
}

export function getDashboardOverview(db: DB) {
  return {
    recovery: getDashboardRecovery(db),
    training_status: getDashboardTrainingStatus(db),
    body_composition: getBodyCompositionLatest(db),
    jobs: getLatestJobRuns(db, 5),
    staleness: getStaleness(db)
  };
}
