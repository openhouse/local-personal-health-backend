import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { beforeEach, describe, expect, it } from 'vitest';
import { openDb } from '../packages/db/src/db';
import { migrate } from '../packages/db/src/migrate';
import { persistRawArtifact } from '../packages/db/src/rawArtifactStore';
import { detectAppleXmlFormat, importAppleHealthInboxFile, importAppleHealthXml, importCorosFile, importCorosSemanticSnapshot, importScreenMetric, readJsonFile } from '../packages/core/src/importers';
import { markCountdownStaleness, runDailySync, updateSourceStaleness } from '../packages/jobs/src/index';
import { importAppleHealthInbox, importCorosInbox, listInboxFiles } from '../packages/jobs/src/inboxSync';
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

  it('apple realistic export with doctype imports without entity expansion failures', () => {
    const db = openDb(path.join(tmp, 'apple-real.db'));
    migrate(db, 'packages/db/migrations');
    const xml = fs.readFileSync('tests/fixtures/apple-health-realistic-export.xml');
    importAppleHealthXml(db, tmp, xml, new Date().toISOString());

    expect((db.prepare('SELECT COUNT(*) c FROM source_observations').get() as any).c).toBe(5);
    expect((db.prepare('SELECT COUNT(*) c FROM sleep_sessions').get() as any).c).toBe(1);
    const body = db.prepare('SELECT weight_kg, body_fat_pct FROM body_composition_samples LIMIT 1').get() as any;
    expect(body.weight_kg).toBe(75.2);
    expect(body.body_fat_pct).toBe(0.19);
    expect((db.prepare('SELECT COUNT(*) c FROM normalized_observations WHERE numeric_value = 42').get() as any).c).toBe(1);
    expect((db.prepare('SELECT COUNT(*) c FROM normalized_observations WHERE numeric_value = 51').get() as any).c).toBe(1);
  });

  it('apple cda export is skipped with clear unsupported message', () => {
    const db = openDb(path.join(tmp, 'apple-cda.db'));
    migrate(db, 'packages/db/migrations');
    const cdaFile = path.join(tmp, 'export_cda.xml');
    fs.copyFileSync('tests/fixtures/apple-health-export-cda.xml', cdaFile);

    const format = detectAppleXmlFormat(fs.readFileSync(cdaFile, 'utf8'));
    expect(format).toBe('cda');

    const result = importAppleHealthInboxFile(db, tmp, cdaFile, new Date().toISOString());
    expect(result.status).toBe('skipped');
    expect(result.message).toContain('unsupported Apple Health format');
    expect((db.prepare('SELECT COUNT(*) c FROM source_observations').get() as any).c).toBe(0);
  });

  it('mixed apple inbox imports HealthData export.xml and skips export_cda.xml', () => {
    const db = openDb(path.join(tmp, 'apple-mixed.db'));
    migrate(db, 'packages/db/migrations');
    const appleDir = path.join(tmp, 'apple-health');
    fs.mkdirSync(appleDir, { recursive: true });
    fs.copyFileSync('tests/fixtures/apple-health-realistic-export.xml', path.join(appleDir, 'export.xml'));
    fs.copyFileSync('tests/fixtures/apple-health-export-cda.xml', path.join(appleDir, 'export_cda.xml'));

    const entries = fs.readdirSync(appleDir).map((name) => {
      const file = path.join(appleDir, name);
      return importAppleHealthInboxFile(db, tmp, file, new Date().toISOString());
    });

    expect(entries.filter((r) => r.status === 'imported').length).toBe(1);
    expect(entries.filter((r) => r.status === 'skipped').length).toBe(1);
    expect(entries.find((r) => r.file.endsWith('export_cda.xml'))?.message).toContain('CDA');
    expect((db.prepare('SELECT COUNT(*) c FROM sleep_sessions').get() as any).c).toBe(1);
  });

  it('namespaced CDA root tag is classified as cda', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?><cda:ClinicalDocument xmlns:cda="urn:hl7-org:v3"><id root="x"/></cda:ClinicalDocument>`;
    expect(detectAppleXmlFormat(xml)).toBe('cda');
  });

  it('recursive inbox listing returns nested workout files', () => {
    const inbox = path.join(tmp, 'coros');
    fs.mkdirSync(path.join(inbox, 'a', 'b'), { recursive: true });
    fs.copyFileSync('tests/fixtures/workout-sample.tcx', path.join(inbox, 'a', 'b', 'nested.tcx'));
    fs.copyFileSync('tests/fixtures/workout-sample.tcx', path.join(inbox, 'top.tcx'));

    const nonRecursive = listInboxFiles(inbox, new Set(['.tcx']), false);
    const recursive = listInboxFiles(inbox, new Set(['.tcx']), true);
    expect(nonRecursive.length).toBe(1);
    expect(recursive.length).toBe(2);
  });

  it('coros extracted nested folder imports multiple workouts and rerun is idempotent', () => {
    const db = openDb(path.join(tmp, 'coros-extracted.db'));
    migrate(db, 'packages/db/migrations');
    const inbox = path.join(tmp, 'import-inbox', 'coros', 'exportSportData_123');
    fs.mkdirSync(path.join(inbox, 'deep'), { recursive: true });
    fs.copyFileSync('tests/fixtures/workout-sample.tcx', path.join(inbox, 'w1.tcx'));
    fs.copyFileSync('tests/fixtures/workout-sample.tcx', path.join(inbox, 'deep', 'w2.tcx'));

    const first = importCorosInbox(db, tmp, path.join(tmp, 'import-inbox', 'coros'));
    expect(first.summary.imported).toBe(2);
    expect((db.prepare('SELECT COUNT(*) c FROM workouts').get() as any).c).toBe(2);

    const second = importCorosInbox(db, tmp, path.join(tmp, 'import-inbox', 'coros'));
    expect(second.summary.imported).toBe(0);
    expect(second.summary.skipped).toBe(2);
    expect((db.prepare('SELECT COUNT(*) c FROM workouts').get() as any).c).toBe(2);
  });

  it('coros zip with multiple workouts imports entry-by-entry and avoids duplicate when extracted dir exists', () => {
    const db = openDb(path.join(tmp, 'coros-zip.db'));
    migrate(db, 'packages/db/migrations');
    const inbox = path.join(tmp, 'import-inbox', 'coros');
    const exportDir = path.join(inbox, 'exportSportData_abc');
    fs.mkdirSync(exportDir, { recursive: true });
    fs.copyFileSync('tests/fixtures/workout-sample.tcx', path.join(exportDir, 'a.tcx'));
    fs.copyFileSync('tests/fixtures/workout-sample.tcx', path.join(exportDir, 'b.tcx'));
    const zipPath = path.join(inbox, 'exportSportData_abc.zip');

    const zipCreate = spawnSync('python3', [
      '-c',
      'import sys, zipfile, pathlib; base=pathlib.Path(sys.argv[1]); out=pathlib.Path(sys.argv[2]);'
      + 'z=zipfile.ZipFile(out, "w");'
      + '[z.write(p, p.relative_to(base).as_posix()) for p in sorted(base.rglob("*")) if p.is_file()];'
      + 'z.close()',
      exportDir,
      zipPath
    ], { encoding: 'utf8' });
    expect(zipCreate.status).toBe(0);

    const output = importCorosInbox(db, tmp, inbox);
    expect(output.summary.imported).toBe(2);
    expect(output.results.some((r) => r.file === zipPath && r.status === 'skipped')).toBe(true);
    expect((db.prepare('SELECT COUNT(*) c FROM workouts').get() as any).c).toBe(2);
  });

  it('coros bad zip marks phase as partial_failure', () => {
    const db = openDb(path.join(tmp, 'coros-bad-zip.db'));
    migrate(db, 'packages/db/migrations');
    const inbox = path.join(tmp, 'import-inbox', 'coros');
    fs.mkdirSync(inbox, { recursive: true });
    fs.writeFileSync(path.join(inbox, 'broken.zip'), Buffer.from('not-a-zip'));

    const id = runDailySync(db, {
      coros_files: () => importCorosInbox(db, tmp, inbox),
      staleness: () => ({ changed: 0 })
    });
    const row = db.prepare('SELECT status, details_json FROM job_runs WHERE id = ?').get(id) as any;
    expect(row.status).toBe('partial_failure');
    const details = JSON.parse(row.details_json);
    expect(details.phases[0].status).toBe('error');
    expect(details.phases[0].output.summary.failed).toBe(1);
  });

  it('apple inbox summary tracks HealthData and CDA counts', () => {
    const db = openDb(path.join(tmp, 'apple-summary.db'));
    migrate(db, 'packages/db/migrations');
    const inbox = path.join(tmp, 'apple');
    fs.mkdirSync(inbox, { recursive: true });
    fs.copyFileSync('tests/fixtures/apple-health-realistic-export.xml', path.join(inbox, 'export.xml'));
    fs.copyFileSync('tests/fixtures/apple-health-export-cda.xml', path.join(inbox, 'export_cda.xml'));

    const output = importAppleHealthInbox(db, tmp, inbox, new Date().toISOString());
    expect(output.summary.found).toBe(2);
    expect(output.summary.imported).toBe(1);
    expect(output.summary.skipped).toBe(1);
    expect(output.formatCounts.healthData).toBe(1);
    expect(output.formatCounts.cda).toBe(1);
    expect(output.results.find((r) => r.file.endsWith('export_cda.xml'))?.format).toBe('cda');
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

  it('job becomes partial_failure when one file in a phase fails and includes phase counts', () => {
    const db = openDb(path.join(tmp, 'job-partial.db'));
    migrate(db, 'packages/db/migrations');

    const id = runDailySync(db, {
      apple_health_xml: () => ({
        summary: { found: 2, imported: 1, failed: 1, skipped: 0 },
        results: [
          { file: 'export.xml', status: 'imported' },
          { file: 'broken.xml', status: 'failed', error: 'boom' }
        ]
      }),
      staleness: () => ({ changed: 0 })
    });

    const row = db.prepare('SELECT status, details_json FROM job_runs WHERE id = ?').get(id) as any;
    expect(row.status).toBe('partial_failure');
    const details = JSON.parse(row.details_json);
    expect(details.phases[0].status).toBe('partial_failure');
    expect(details.phases[0].output.summary.failed).toBe(1);
    expect(details.phases[0].output.summary.imported).toBe(1);
  });

  it('metric history can query by metric family string', () => {
    const db = openDb(path.join(tmp, 'h.db'));
    migrate(db, 'packages/db/migrations');
    importScreenMetric(db, tmp, readJsonFile('tests/fixtures/screen-intensity.json'));
    const history = getMetricHistory(db, 'intensity_trend_pct') as any[];
    expect(history.length).toBeGreaterThan(0);
  });
});
