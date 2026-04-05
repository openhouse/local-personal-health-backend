import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { openDb } from '../packages/db/src/db';
import { migrate } from '../packages/db/src/migrate';
import { persistRawArtifact } from '../packages/db/src/rawArtifactStore';
import { importAppleHealthXml, importCorosFile, importCorosSemanticSnapshot, importScreenMetric, readJsonFile } from '../packages/core/src/importers';
import { markCountdownStaleness, runDailySync, updateSourceStaleness } from '../packages/jobs/src/index';
import { getLatestAssessment, getMetricHistory } from '../packages/read-models/src/index';

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'health-'));
});

describe('foundation', () => {
  it('migration bootstraps schema', () => {
    const db = openDb(path.join(tmp, 'a.db'));
    migrate(db, 'packages/db/migrations');
    const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='raw_artifacts'").get() as any;
    expect(t.name).toBe('raw_artifacts');
  });

  it('raw artifact write/read keeps provenance rows distinct', () => {
    const db = openDb(path.join(tmp, 'b.db'));
    migrate(db, 'packages/db/migrations');
    const bytes = Buffer.from('{"x":1}');
    const id1 = persistRawArtifact(db, tmp, {
      sourceApp: 'coros', sourceSurface: 'manual_screen', captureMethod: 'manual_entry', captureConfidence: 1,
      capturedAt: new Date().toISOString(), artifactType: 'json', contentMime: 'application/json', bytes, subdir: 'raw'
    });
    const id2 = persistRawArtifact(db, tmp, {
      sourceApp: 'withings', sourceSurface: 'mobile_app', captureMethod: 'manual_entry', captureConfidence: 1,
      capturedAt: new Date().toISOString(), artifactType: 'json', contentMime: 'application/json', bytes, subdir: 'raw'
    });
    expect(id1).not.toBe(id2);
    expect((db.prepare('SELECT COUNT(*) c FROM raw_artifacts').get() as any).c).toBe(2);
  });

  it('screen metric import is idempotent including interpretation/target/assessment/ranges', () => {
    const db = openDb(path.join(tmp, 'c.db'));
    migrate(db, 'packages/db/migrations');
    const recovery = readJsonFile('tests/fixtures/screen-recovery.json');
    const intensity = readJsonFile('tests/fixtures/screen-intensity.json');

    importScreenMetric(db, tmp, recovery);
    importScreenMetric(db, tmp, recovery);
    importScreenMetric(db, tmp, intensity);
    importScreenMetric(db, tmp, intensity);

    expect((db.prepare('SELECT COUNT(*) c FROM source_observations WHERE source_metric_key = ?').get('recovery_hours_remaining') as any).c).toBe(1);
    expect((db.prepare('SELECT COUNT(*) c FROM normalized_observations').get() as any).c).toBe(2);
    expect((db.prepare('SELECT COUNT(*) c FROM interpretation_snapshots').get() as any).c).toBe(2);
    expect((db.prepare('SELECT COUNT(*) c FROM target_snapshots').get() as any).c).toBe(1);
    expect((db.prepare('SELECT COUNT(*) c FROM assessments').get() as any).c).toBe(2);
    expect((db.prepare('SELECT COUNT(*) c FROM range_sets').get() as any).c).toBe(1);
    expect((db.prepare('SELECT COUNT(*) c FROM range_bands').get() as any).c).toBe(3);

    const assessment = getLatestAssessment(db, 'intensity_trend_pct') as any;
    expect(assessment.matched_band_label).toBe('Maintaining');
  });

  it('semantic snapshot uses one raw artifact and one semantic snapshot for multiple metrics', () => {
    const db = openDb(path.join(tmp, 'd.db'));
    migrate(db, 'packages/db/migrations');
    const payload = readJsonFile('tests/fixtures/semantic-snapshot.json');
    importCorosSemanticSnapshot(db, tmp, payload);
    importCorosSemanticSnapshot(db, tmp, payload);

    expect((db.prepare('SELECT COUNT(*) c FROM semantic_snapshots').get() as any).c).toBe(1);
    expect((db.prepare('SELECT COUNT(*) c FROM source_observations').get() as any).c).toBe(2);
    const link = db.prepare('SELECT COUNT(DISTINCT raw_artifact_id) c1, COUNT(DISTINCT semantic_snapshot_id) c2 FROM source_observations').get() as any;
    expect(link.c1).toBe(1);
    expect(link.c2).toBe(1);
    expect((db.prepare('SELECT COUNT(*) c FROM card_snapshots').get() as any).c).toBe(1);
  });

  it('apple xml import is idempotent and populates body composition + sleep sessions', () => {
    const db = openDb(path.join(tmp, 'e.db'));
    migrate(db, 'packages/db/migrations');
    const xml = fs.readFileSync('tests/fixtures/apple-health-sample.xml');
    importAppleHealthXml(db, tmp, xml, new Date().toISOString());
    importAppleHealthXml(db, tmp, xml, new Date().toISOString());

    expect((db.prepare('SELECT COUNT(*) c FROM source_observations').get() as any).c).toBe(4);
    expect((db.prepare('SELECT COUNT(*) c FROM sleep_sessions').get() as any).c).toBe(1);
    expect((db.prepare('SELECT COUNT(*) c FROM body_composition_samples').get() as any).c).toBe(1);
  });

  it('countdown derives target_at and stale marking flips', () => {
    const db = openDb(path.join(tmp, 'f.db'));
    migrate(db, 'packages/db/migrations');
    const payload = { ...readJsonFile('tests/fixtures/screen-recovery.json'), observed_at: '2020-01-01T00:00:00Z', value_duration_seconds: 1 };
    importScreenMetric(db, tmp, payload);
    const target = db.prepare('SELECT target_at FROM target_snapshots').get() as any;
    expect(target.target_at).toBeTruthy();
    markCountdownStaleness(db);
    expect((db.prepare('SELECT is_stale FROM normalized_observations').get() as any).is_stale).toBe(1);
  });

  it('job run transitions + staleness and workout import work', () => {
    const db = openDb(path.join(tmp, 'g.db'));
    migrate(db, 'packages/db/migrations');
    importScreenMetric(db, tmp, readJsonFile('tests/fixtures/screen-intensity.json'));
    importCorosFile(db, tmp, 'tests/fixtures/workout-sample.tcx', fs.readFileSync('tests/fixtures/workout-sample.tcx'));

    const id = runDailySync(db, {
      ok: () => ({ ok: true }),
      staleness: () => updateSourceStaleness(db, { 'coros:manual_screen': 1, 'coros:export_file': 1 }),
      bad: () => {
        throw new Error('x');
      }
    });
    const row = db.prepare('SELECT * FROM job_runs WHERE id = ?').get(id) as any;
    expect(row.status).toBe('partial_failure');
    expect((db.prepare('SELECT COUNT(*) c FROM source_staleness').get() as any).c).toBeGreaterThan(0);
    expect((db.prepare('SELECT COUNT(*) c FROM workouts').get() as any).c).toBe(1);
    expect((db.prepare('SELECT COUNT(*) c FROM workout_laps').get() as any).c).toBeGreaterThan(0);
  });

  it('metric history can query by metric family string', () => {
    const db = openDb(path.join(tmp, 'h.db'));
    migrate(db, 'packages/db/migrations');
    importScreenMetric(db, tmp, readJsonFile('tests/fixtures/screen-intensity.json'));
    const history = getMetricHistory(db, 'intensity_trend_pct') as any[];
    expect(history.length).toBeGreaterThan(0);
  });
});
