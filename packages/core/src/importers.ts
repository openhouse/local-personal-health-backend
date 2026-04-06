import fs from 'node:fs';
import crypto from 'node:crypto';
import { DB, withTransaction } from '../../db/src/db';
import { persistRawArtifact } from '../../db/src/rawArtifactStore';
import { parseScreenMetricPayload } from '../../parsers/screen-metrics/src/index';
import { parseAppleHealthXml } from '../../parsers/health-export/src/index';
import { parseTcxSummary } from '../../parsers/tcx/src/index';
import { parseFitSummary } from '../../parsers/fit/src/index';
import { metricFamilies } from './domain';

type ImportContext = { rawArtifactId: number; semanticSnapshotId: number; cardSnapshotId?: number | null };

const BODY_METRICS = new Set(['weight', 'body_fat_pct', 'lean_mass_pct', 'muscle_mass', 'water_mass', 'bmi']);

function stableHash(input: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

function ensureMetricDefinition(db: DB, metricKey: string): number {
  const existing = db.prepare('SELECT id FROM metric_definitions WHERE metric_key = ?').get(metricKey) as { id: number } | undefined;
  if (existing) return existing.id;
  const id = db.prepare('INSERT INTO metric_definitions(metric_key, metric_family, metric_shape, canonical_unit) VALUES(?,?,?,?)')
    .run(metricKey, metricKey, 'numeric_or_duration', null).lastInsertRowid;
  return Number(id);
}

function getOrCreateCardSnapshot(db: DB, payload: any, rawArtifactId: number): number | null {
  const cardKey = payload.card_key ?? payload.screen_name;
  if (!cardKey) return null;
  const fp = stableHash({ source_app: payload.source_app, source_surface: payload.source_surface, observed_at: payload.observed_at, card_key: cardKey, status_label: payload.status_label });
  const existing = db.prepare('SELECT id FROM card_snapshots WHERE import_fingerprint = ?').get(fp) as any;
  if (existing) return existing.id;
  return Number(db.prepare(`INSERT INTO card_snapshots(
    source_app, source_surface, observed_at, card_key, title, status_label, summary_text, summary_json, raw_artifact_id, import_fingerprint
  ) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    payload.source_app, payload.source_surface, payload.observed_at, cardKey, payload.screen_name ?? payload.card_key ?? null,
    payload.status_label ?? null, payload.recommendation_text ?? payload.notes ?? null,
    JSON.stringify(payload), rawArtifactId, fp
  ).lastInsertRowid);
}

function createOrGetRangeSet(db: DB, payload: any): { rangeSetId: number | null; matchedBandId: number | null } {
  if (!payload.bands?.length) return { rangeSetId: null, matchedBandId: null };
  const ordered = [...payload.bands].sort((a, b) => a.sort_order - b.sort_order).map((b) => ({
    label: b.label, min_value: b.min_value ?? null, max_value: b.max_value ?? null,
    unit: b.unit ?? payload.unit ?? null, inclusive_min: b.inclusive_min ?? true, inclusive_max: b.inclusive_max ?? true, sort_order: b.sort_order
  }));
  const signature = stableHash({ metric_family: payload.metric_family, context: payload.range_set_name ?? `${payload.metric_family}_imported`, bands: ordered });
  const latest = db.prepare(`SELECT id, signature FROM range_sets WHERE source_app=? AND source_surface=? AND metric_family=? AND context_name=? ORDER BY id DESC LIMIT 1`)
    .get(payload.source_app, payload.source_surface, payload.metric_family, payload.range_set_name ?? `${payload.metric_family}_imported`) as any;

  let rangeSetId: number;
  if (latest && latest.signature === signature) {
    rangeSetId = latest.id;
  } else {
    rangeSetId = Number(db.prepare(`INSERT INTO range_sets(source_app, source_surface, metric_family, context_name, range_type, valid_from, notes, signature)
      VALUES(?,?,?,?,?,?,?,?)`).run(
      payload.source_app, payload.source_surface, payload.metric_family,
      payload.range_set_name ?? `${payload.metric_family}_imported`, 'recommendation', payload.observed_at, payload.notes ?? null, signature
    ).lastInsertRowid);
    for (const b of ordered) {
      db.prepare(`INSERT INTO range_bands(range_set_id,label,min_value,max_value,unit,inclusive_min,inclusive_max,sort_order)
        VALUES(?,?,?,?,?,?,?,?)`).run(rangeSetId, b.label, b.min_value, b.max_value, b.unit, b.inclusive_min ? 1 : 0, b.inclusive_max ? 1 : 0, b.sort_order);
    }
  }

  const bands = db.prepare('SELECT * FROM range_bands WHERE range_set_id = ? ORDER BY sort_order').all(rangeSetId) as any[];
  const matched = payload.value_number == null ? null : (bands.find((b) => {
    const minOk = b.min_value == null ? true : (b.inclusive_min ? payload.value_number >= b.min_value : payload.value_number > b.min_value);
    const maxOk = b.max_value == null ? true : (b.inclusive_max ? payload.value_number <= b.max_value : payload.value_number < b.max_value);
    return minOk && maxOk;
  }) ?? null);

  return { rangeSetId, matchedBandId: matched?.id ?? null };
}

function upsertBodyComposition(db: DB, sourceApp: string, sourceSurface: string, observedAt: string, rawArtifactId: number, metricFamily: string, value: number | null): void {
  if (!BODY_METRICS.has(metricFamily) || value == null) return;
  const bucket = `${sourceApp}|${sourceSurface}|${new Date(observedAt).toISOString()}`;
  const existing = db.prepare('SELECT id, weight_kg, body_fat_pct, lean_mass_pct FROM body_composition_samples WHERE sample_key = ?').get(bucket) as any;
  const row = existing ?? { weight_kg: null, body_fat_pct: null, lean_mass_pct: null, muscle_mass_kg: null, water_mass_kg: null, bmi: null };
  if (metricFamily === 'weight') row.weight_kg = value;
  if (metricFamily === 'body_fat_pct') row.body_fat_pct = value;
  if (metricFamily === 'lean_mass_pct') row.lean_mass_pct = value;

  if (existing) {
    db.prepare('UPDATE body_composition_samples SET weight_kg=?, body_fat_pct=?, lean_mass_pct=? WHERE id=?')
      .run(row.weight_kg, row.body_fat_pct, row.lean_mass_pct, existing.id);
  } else {
    db.prepare(`INSERT INTO body_composition_samples(observed_at, weight_kg, body_fat_pct, lean_mass_pct, source_app, source_surface, raw_artifact_id, sample_key)
      VALUES(?,?,?,?,?,?,?,?)`).run(observedAt, row.weight_kg, row.body_fat_pct, row.lean_mass_pct, sourceApp, sourceSurface, rawArtifactId, bucket);
  }
}

function writeObservationFromPayload(db: DB, payload: any, context: ImportContext) {
  const remainingSeconds = payload.remaining_seconds ?? payload.value_duration_seconds ?? null;
  const derivedTargetAt = (!payload.target_at && payload.metric_family === 'recovery_hours_remaining' && remainingSeconds != null)
    ? new Date(new Date(payload.observed_at).getTime() + remainingSeconds * 1000).toISOString()
    : payload.target_at ?? null;

  const fingerprint = stableHash({
    source_app: payload.source_app,
    source_surface: payload.source_surface,
    capture_method: payload.capture_method,
    metric_family: payload.metric_family,
    observed_at: payload.observed_at,
    value_number: payload.value_number ?? null,
    value_text: payload.value_text ?? null,
    duration: remainingSeconds,
    unit: payload.unit ?? null,
    status_label: payload.status_label ?? null,
    target_at: derivedTargetAt
  });

  let sourceObsId = (db.prepare('SELECT id FROM source_observations WHERE import_fingerprint = ?').get(fingerprint) as any)?.id as number | undefined;
  if (!sourceObsId) {
    sourceObsId = Number(db.prepare(`INSERT INTO source_observations(
      source_app, source_surface, capture_method, capture_confidence,
      source_entity_type, source_metric_key, observed_at, reported_as_of, target_at,
      value_number, value_text, value_duration_seconds, unit, value_json,
      raw_artifact_id, semantic_snapshot_id, card_snapshot_id, freshness_ttl_seconds, import_fingerprint
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      payload.source_app, payload.source_surface, payload.capture_method, payload.capture_confidence,
      'screen_metric', payload.metric_family, payload.observed_at, payload.reported_as_of ?? payload.observed_at,
      derivedTargetAt,
      payload.value_number ?? null, payload.value_text ?? null, remainingSeconds,
      payload.unit ?? null, JSON.stringify(payload), context.rawArtifactId, context.semanticSnapshotId, context.cardSnapshotId ?? null,
      48 * 3600, fingerprint
    ).lastInsertRowid);
  }

  const metricId = ensureMetricDefinition(db, payload.metric_family);
  db.prepare(`INSERT OR IGNORE INTO normalized_observations(
      metric_id, observed_at, as_of_at, numeric_value, text_value, duration_seconds, target_at, canonical_unit, source_observation_id, quality_flag, is_stale
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
    metricId,
    payload.observed_at,
    payload.reported_as_of ?? payload.observed_at,
    payload.value_number ?? null,
    payload.value_text ?? null,
    remainingSeconds,
    derivedTargetAt,
    payload.unit ?? null,
    sourceObsId,
    'as_imported',
    derivedTargetAt ? (new Date(derivedTargetAt) < new Date() ? 1 : 0) : 0
  );
  const normalizedId = (db.prepare('SELECT id FROM normalized_observations WHERE source_observation_id=?').get(sourceObsId) as any).id as number;

  let interpretationId: number | null = null;
  if (payload.status_label) {
    const fp = stableHash({ sourceObsId, label: payload.status_label });
    interpretationId = (db.prepare('SELECT id FROM interpretation_snapshots WHERE import_fingerprint=?').get(fp) as any)?.id ?? null;
    if (!interpretationId) {
      interpretationId = Number(db.prepare(`INSERT INTO interpretation_snapshots(
        source_app, source_surface, capture_method, metric_family, observed_at, label, raw_artifact_id, card_snapshot_id, semantic_snapshot_id, linked_observation_id, import_fingerprint
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
        payload.source_app, payload.source_surface, payload.capture_method, payload.metric_family, payload.observed_at, payload.status_label,
        context.rawArtifactId, context.cardSnapshotId ?? null, context.semanticSnapshotId, sourceObsId, fp
      ).lastInsertRowid);
    }
  }

  let targetSnapshotId: number | null = null;
  if (remainingSeconds != null && payload.metric_family === 'recovery_hours_remaining') {
    const fp = stableHash({ sourceObsId, remainingSeconds, derivedTargetAt });
    targetSnapshotId = (db.prepare('SELECT id FROM target_snapshots WHERE import_fingerprint=?').get(fp) as any)?.id ?? null;
    if (!targetSnapshotId) {
      targetSnapshotId = Number(db.prepare(`INSERT INTO target_snapshots(
        source_app, source_surface, metric_family, observed_at, target_label, remaining_seconds, target_at,
        status_label, recommendation_text, raw_artifact_id, card_snapshot_id, linked_observation_id, import_fingerprint
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        payload.source_app, payload.source_surface, payload.metric_family, payload.observed_at,
        payload.target_label ?? 'full_recovery', remainingSeconds, derivedTargetAt,
        payload.status_label ?? null, payload.recommendation_text ?? payload.notes ?? null,
        context.rawArtifactId, context.cardSnapshotId ?? null, sourceObsId, fp
      ).lastInsertRowid);
    }
  }

  const { rangeSetId, matchedBandId } = createOrGetRangeSet(db, payload);

  const assessmentFp = stableHash({ sourceObsId, interpretationId, targetSnapshotId, rangeSetId, matchedBandId });
  let assessmentId = (db.prepare('SELECT id FROM assessments WHERE import_fingerprint=?').get(assessmentFp) as any)?.id as number | undefined;
  if (!assessmentId) {
    assessmentId = Number(db.prepare(`INSERT INTO assessments(
      observation_id, normalized_observation_id, interpretation_snapshot_id, target_snapshot_id, range_set_id, matched_range_band_id,
      standing_label, standing_numeric_value, explanation, import_fingerprint
    ) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
      sourceObsId, normalizedId, interpretationId, targetSnapshotId, rangeSetId, matchedBandId,
      payload.status_label ?? null, payload.value_number ?? null, payload.notes ?? null, assessmentFp
    ).lastInsertRowid);
  }

  upsertBodyComposition(db, payload.source_app, payload.source_surface, payload.observed_at, context.rawArtifactId, payload.metric_family, payload.value_number ?? null);

  return { sourceObservationId: sourceObsId, normalizedObservationId: normalizedId, interpretationId, targetSnapshotId, assessmentId, rangeSetId };
}

export function importScreenMetric(db: DB, rawRoot: string, input: unknown, existingContext?: ImportContext) {
  const payload = parseScreenMetricPayload(input);
  return withTransaction(db, () => {
    const context = existingContext ?? (() => {
      const rawId = persistRawArtifact(db, rawRoot, {
        sourceApp: payload.source_app,
        sourceSurface: payload.source_surface,
        captureMethod: payload.capture_method,
        captureConfidence: payload.capture_confidence,
        capturedAt: payload.observed_at,
        artifactType: 'manual_json',
        contentMime: 'application/json',
        bytes: Buffer.from(JSON.stringify(payload, null, 2)),
        subdir: 'screens',
        meta: { notes: payload.notes, screenshot_path: payload.screenshot_path }
      });
      const semanticFp = stableHash({ source_app: payload.source_app, source_surface: payload.source_surface, screen: payload.screen_name ?? payload.card_key ?? payload.metric_family, observed_at: payload.observed_at, payload });
      const existing = db.prepare('SELECT id FROM semantic_snapshots WHERE import_fingerprint=?').get(semanticFp) as any;
      const semanticId = existing?.id ?? Number(db.prepare(`INSERT INTO semantic_snapshots(
        source_app, source_surface, capture_method, capture_confidence, screen_name, observed_at, reported_as_of, payload_json, raw_artifact_id, import_fingerprint
      ) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
        payload.source_app, payload.source_surface, payload.capture_method, payload.capture_confidence,
        payload.screen_name ?? payload.card_key ?? payload.metric_family, payload.observed_at, payload.reported_as_of ?? payload.observed_at,
        JSON.stringify(payload), rawId, semanticFp
      ).lastInsertRowid);
      const cardId = getOrCreateCardSnapshot(db, payload, rawId);
      return { rawArtifactId: rawId, semanticSnapshotId: semanticId, cardSnapshotId: cardId };
    })();

    return { ...writeObservationFromPayload(db, payload, context), rawArtifactId: context.rawArtifactId, semanticSnapshotId: context.semanticSnapshotId, cardSnapshotId: context.cardSnapshotId };
  });
}

export function importCorosSemanticSnapshot(db: DB, rawRoot: string, snapshot: any) {
  return withTransaction(db, () => {
    const rawId = persistRawArtifact(db, rawRoot, {
      sourceApp: snapshot.source_app ?? 'coros',
      sourceSurface: snapshot.source_surface ?? 'manual_screen',
      captureMethod: snapshot.capture_method ?? 'manual_entry',
      captureConfidence: snapshot.capture_confidence ?? 0.95,
      capturedAt: snapshot.observed_at,
      artifactType: 'manual_json',
      contentMime: 'application/json',
      bytes: Buffer.from(JSON.stringify(snapshot, null, 2)),
      subdir: 'screens',
      meta: { notes: snapshot.notes }
    });
    const semanticFp = stableHash({ source_app: snapshot.source_app ?? 'coros', source_surface: snapshot.source_surface ?? 'manual_screen', observed_at: snapshot.observed_at, screen_name: snapshot.screen_name, metrics: snapshot.metrics });
    const existingSem = db.prepare('SELECT id FROM semantic_snapshots WHERE import_fingerprint=?').get(semanticFp) as any;
    const semanticId = existingSem?.id ?? Number(db.prepare(`INSERT INTO semantic_snapshots(
      source_app, source_surface, capture_method, capture_confidence, screen_name, observed_at, reported_as_of, payload_json, raw_artifact_id, import_fingerprint
    ) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
      snapshot.source_app ?? 'coros', snapshot.source_surface ?? 'manual_screen', snapshot.capture_method ?? 'manual_entry', snapshot.capture_confidence ?? 0.95,
      snapshot.screen_name ?? 'semantic_snapshot', snapshot.observed_at, snapshot.reported_as_of ?? snapshot.observed_at,
      JSON.stringify(snapshot), rawId, semanticFp
    ).lastInsertRowid);

    const cardId = getOrCreateCardSnapshot(db, { ...snapshot, card_key: snapshot.screen_name }, rawId);

    const results = (snapshot.metrics ?? []).map((metric: any) => importScreenMetric(db, rawRoot, {
      source_app: snapshot.source_app ?? 'coros',
      source_surface: snapshot.source_surface ?? 'manual_screen',
      capture_method: snapshot.capture_method ?? 'manual_entry',
      capture_confidence: snapshot.capture_confidence ?? 0.95,
      observed_at: snapshot.observed_at,
      reported_as_of: snapshot.reported_as_of,
      screen_name: snapshot.screen_name,
      card_key: snapshot.screen_name,
      metric_family: metric.metric_family,
      value_number: metric.value_number,
      value_duration_seconds: metric.value_duration_seconds,
      target_at: metric.target_at,
      status_label: metric.status_label,
      recommendation_text: metric.recommendation_text ?? snapshot.notes,
      range_set_name: metric.range_set_name,
      bands: metric.bands,
      unit: metric.unit,
      notes: snapshot.notes
    }, { rawArtifactId: rawId, semanticSnapshotId: semanticId, cardSnapshotId: cardId }));

    return { rawArtifactId: rawId, semanticSnapshotId: semanticId, count: results.length, results };
  });
}

export function importAppleHealthXml(db: DB, rawRoot: string, xmlBytes: Buffer, observedAt: string) {
  const xml = xmlBytes.toString('utf8');
  return withTransaction(db, () => {
    const rawId = persistRawArtifact(db, rawRoot, {
      sourceApp: 'apple_health', sourceSurface: 'xml_export', captureMethod: 'apple_health_xml_export', captureConfidence: 1,
      capturedAt: observedAt, artifactType: 'xml', contentMime: 'application/xml', bytes: xmlBytes, subdir: 'apple-health'
    });
    const observations = parseAppleHealthXml(xml);
    for (const o of observations) {
      const fingerprint = stableHash({ source: 'apple_health', metric: o.metricKey, observedAt: o.observedAt, value: o.valueNumber, startAt: o.startAt, endAt: o.endAt });
      const existing = db.prepare('SELECT id FROM source_observations WHERE import_fingerprint = ?').get(fingerprint) as any;
      const obsId = existing?.id ?? Number(db.prepare(`INSERT INTO source_observations(
        source_app, source_surface, capture_method, capture_confidence, source_entity_type, source_metric_key,
        observed_at, start_at, end_at, value_number, unit, raw_artifact_id, import_fingerprint
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        'apple_health', 'xml_export', 'apple_health_xml_export', 1, 'apple_record', o.metricKey,
        o.observedAt, o.startAt ?? null, o.endAt ?? null, o.valueNumber ?? null, o.unit ?? null, rawId, fingerprint
      ).lastInsertRowid);
      const metricId = ensureMetricDefinition(db, o.metricKey);
      db.prepare(`INSERT OR IGNORE INTO normalized_observations(metric_id, observed_at, start_at, end_at, numeric_value, duration_seconds, canonical_unit, source_observation_id, quality_flag)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(metricId, o.observedAt, o.startAt ?? null, o.endAt ?? null, o.metricKey === 'sleep_duration' ? null : (o.valueNumber ?? null), o.metricKey === 'sleep_duration' ? Math.round(o.valueNumber ?? 0) : null, o.unit ?? null, obsId, 'as_imported');

      if (o.metricKey === 'sleep_duration') {
        const sleepKey = stableHash({ source: 'apple_health', start: o.startAt ?? o.observedAt, end: o.endAt ?? o.observedAt, duration: o.valueNumber });
        db.prepare(`INSERT OR IGNORE INTO sleep_sessions(source_app, start_at, end_at, duration_seconds, raw_artifact_id, sample_key)
          VALUES(?,?,?,?,?,?)`).run('apple_health', o.startAt ?? o.observedAt, o.endAt ?? o.observedAt, Math.round(o.valueNumber ?? 0), rawId, sleepKey);
      }
      upsertBodyComposition(db, 'apple_health', 'xml_export', o.observedAt, rawId, o.metricKey, o.valueNumber ?? null);
    }
    return { rawId, count: observations.length };
  });
}

export type AppleXmlFormat = 'health_data' | 'cda' | 'unsupported';
export type AppleInboxImportResult = {
  file: string;
  status: 'imported' | 'failed' | 'skipped';
  format: AppleXmlFormat;
  message: string;
  importedCount?: number;
  error?: string;
};

function stripPrologAndDoctype(xml: string): string {
  return xml
    .replace(/^\uFEFF?/, '')
    .replace(/<\?xml[\s\S]*?\?>/i, '')
    .replace(/<!DOCTYPE[\s\S]*?\]\s*>/i, '')
    .replace(/<!DOCTYPE[\s\S]*?>/i, '')
    .trimStart();
}

export function detectAppleXmlFormat(xml: string): AppleXmlFormat {
  const normalized = stripPrologAndDoctype(xml);
  const rootTag = normalized.match(/^<([A-Za-z_][\w:.-]*)\b/)?.[1]?.toLowerCase();
  const rootTagLocal = rootTag?.includes(':') ? rootTag.split(':').pop() : rootTag;
  if (rootTagLocal === 'healthdata') return 'health_data';
  if (rootTagLocal === 'clinicaldocument') return 'cda';
  return 'unsupported';
}

export function importAppleHealthInboxFile(db: DB, rawRoot: string, file: string, observedAt: string): AppleInboxImportResult {
  try {
    const xmlBytes = fs.readFileSync(file);
    const format = detectAppleXmlFormat(xmlBytes.toString('utf8'));
    if (format === 'cda') {
      return {
        file,
        status: 'skipped',
        format,
        message: 'unsupported Apple Health format: expected HealthData export.xml, got CDA document'
      };
    }
    if (format !== 'health_data') {
      return {
        file,
        status: 'skipped',
        format,
        message: 'unsupported Apple Health format: expected HealthData export.xml'
      };
    }
    const result = importAppleHealthXml(db, rawRoot, xmlBytes, observedAt);
    return {
      file,
      status: 'imported',
      format,
      message: 'imported Apple Health HealthData export.xml',
      importedCount: result.count
    };
  } catch (error) {
    return {
      file,
      status: 'failed',
      format: 'unsupported',
      message: 'apple health xml import failed',
      error: String(error)
    };
  }
}

export function importCorosFile(db: DB, rawRoot: string, fileName: string, bytes: Buffer) {
  return withTransaction(db, () => {
    const lower = fileName.toLowerCase();
    if (!lower.endsWith('.tcx') && !lower.endsWith('.fit')) {
      throw new Error(`unsupported COROS workout payload: expected .tcx or .fit, got ${fileName}`);
    }
    const artifactType = lower.endsWith('.tcx') ? 'tcx' : 'fit';
    const rawId = persistRawArtifact(db, rawRoot, {
      sourceApp: 'coros', sourceSurface: 'export_file', captureMethod: 'official_export_file', captureConfidence: 1,
      capturedAt: new Date().toISOString(), artifactType, contentMime: 'application/octet-stream', bytes, subdir: 'coros'
    });
    const summary = artifactType === 'tcx' ? parseTcxSummary(bytes.toString('utf8')) : parseFitSummary(bytes);
    const sourceRecordId = stableHash({ fileName: fileName.split('/').pop(), summary });
    const insertResult = db.prepare(`INSERT OR IGNORE INTO workouts(source_app, source_record_id, started_at, duration_seconds, distance_meters, raw_artifact_id)
      VALUES(?,?,?,?,?,?)`).run('coros', sourceRecordId, summary.startedAt ?? null, summary.durationSeconds ?? null, summary.distanceMeters ?? null, rawId);
    const workout = db.prepare('SELECT id FROM workouts WHERE source_app=? AND source_record_id=?').get('coros', sourceRecordId) as any;
    if (artifactType === 'tcx' && workout?.id) {
      for (const lap of summary.laps ?? []) {
        db.prepare('INSERT OR IGNORE INTO workout_laps(workout_id, lap_index, duration_seconds, distance_meters, avg_hr) VALUES(?,?,?,?,?)')
          .run(workout.id, lap.lapIndex, lap.durationSeconds ?? null, lap.distanceMeters ?? null, lap.avgHr ?? null);
      }
    }
    const inserted = insertResult.changes > 0;
    return {
      rawId,
      workoutId: workout?.id ?? null,
      status: inserted ? 'imported' : 'skipped',
      message: inserted ? 'imported workout file' : 'duplicate workout file skipped'
    } as const;
  });
}

export function seedMetricDefinitions(db: DB): void {
  for (const metric of metricFamilies) {
    ensureMetricDefinition(db, metric);
  }
}

export function readJsonFile(file: string): any {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
