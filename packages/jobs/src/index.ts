import fs from 'node:fs';
import path from 'node:path';
import { DB } from '../../db/src/db';

type JobFn = (db: DB) => unknown;

type PhaseStatus = 'ok' | 'partial_failure' | 'error';

function tryAcquireLock(db: DB, lockName: string, owner: string): boolean {
  try {
    db.prepare('INSERT INTO job_locks(lock_name, owner, acquired_at) VALUES(?,?,?)').run(lockName, owner, new Date().toISOString());
    return true;
  } catch {
    return false;
  }
}

function releaseLock(db: DB, lockName: string): void {
  db.prepare('DELETE FROM job_locks WHERE lock_name = ?').run(lockName);
}

export function markCountdownStaleness(db: DB): number {
  const result = db.prepare(`UPDATE normalized_observations
    SET is_stale = 1
    WHERE target_at IS NOT NULL AND datetime(target_at) < datetime('now')`).run();
  return result.changes;
}

export function updateSourceStaleness(db: DB, staleHoursBySource: Record<string, number>): number {
  const rows = db.prepare(`
    SELECT source_app, source_surface, MAX(observed_at) as last_seen_at
    FROM source_observations
    GROUP BY source_app, source_surface
  `).all() as Array<{ source_app: string; source_surface: string; last_seen_at: string }>;

  let changed = 0;
  for (const row of rows) {
    const key = `${row.source_app}:${row.source_surface}`;
    const hours = staleHoursBySource[key] ?? staleHoursBySource[row.source_app] ?? 48;
    const staleAfter = new Date(new Date(row.last_seen_at).getTime() + hours * 3600 * 1000).toISOString();
    const isStale = new Date(staleAfter) < new Date() ? 1 : 0;
    const detail = JSON.stringify({ stale_hours: hours });
    db.prepare(`INSERT INTO source_staleness(source_app, source_surface, metric_family, last_observed_at, last_seen_at, stale_after, is_stale, detail_json)
      VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(source_app, source_surface, metric_family) DO UPDATE SET
      last_observed_at=excluded.last_observed_at,
      last_seen_at=excluded.last_seen_at,
      stale_after=excluded.stale_after,
      is_stale=excluded.is_stale,
      detail_json=excluded.detail_json`).run(row.source_app, row.source_surface, null, row.last_seen_at, row.last_seen_at, staleAfter, isStale, detail);
    changed += 1;
  }
  return changed;
}

export function runDailySync(db: DB, jobs: Record<string, JobFn>): number {
  const owner = `daily-${process.pid}`;
  if (!tryAcquireLock(db, 'daily_sync', owner)) {
    const id = db.prepare('INSERT INTO job_runs(job_name, started_at, finished_at, status, details_json) VALUES(?,?,?,?,?)')
      .run('daily_sync', new Date().toISOString(), new Date().toISOString(), 'skipped_locked', JSON.stringify({ owner })).lastInsertRowid;
    return Number(id);
  }

  const startedAt = new Date().toISOString();
  const jobRunId = Number(db.prepare('INSERT INTO job_runs(job_name, started_at, status, details_json) VALUES(?,?,?,?)')
    .run('daily_sync', startedAt, 'running', JSON.stringify({ phases: [] })).lastInsertRowid);

  const ingestionId = Number(db.prepare('INSERT INTO ingestion_runs(run_type, started_at, status) VALUES(?,?,?)').run('daily_sync', startedAt, 'running').lastInsertRowid);
  const phases: any[] = [];
  for (const [name, fn] of Object.entries(jobs)) {
    try {
      const output = fn(db);
      phases.push({ name, status: derivePhaseStatus(output), output });
    } catch (error) {
      phases.push({ name, status: 'error', error: String(error) });
    }
  }

  const status = phases.some((p) => p.status === 'error' || p.status === 'partial_failure') ? 'partial_failure' : 'completed';

  db.prepare('UPDATE ingestion_runs SET finished_at = ?, status = ?, summary_json = ? WHERE id = ?')
    .run(new Date().toISOString(), status, JSON.stringify({ phases }), ingestionId);

  db.prepare('UPDATE job_runs SET finished_at = ?, status = ?, details_json = ? WHERE id = ?')
    .run(new Date().toISOString(), status, JSON.stringify({ phases, ingestionRunId: ingestionId }), jobRunId);

  db.prepare('INSERT INTO sync_reports(job_run_id, reported_at, summary_json) VALUES(?,?,?)')
    .run(jobRunId, new Date().toISOString(), JSON.stringify({ phases, status }));

  releaseLock(db, 'daily_sync');
  return jobRunId;
}

function derivePhaseStatus(output: unknown): PhaseStatus {
  const summary = findSummary(output);
  if (summary) {
    if (summary.failed > 0 && summary.imported === 0) return 'error';
    if (summary.failed > 0) return 'partial_failure';
    return 'ok';
  }

  const flat = flatten(output);
  if (flat.length === 0) return 'ok';
  const failures = flat.filter((entry) => entry.status === 'failed' || entry.ok === false).length;
  const successes = flat.filter((entry) => entry.status === 'imported' || entry.ok === true).length;
  if (failures > 0 && successes === 0) return 'error';
  if (failures > 0) return 'partial_failure';
  return 'ok';
}

function findSummary(output: unknown): { imported: number; failed: number; skipped: number } | null {
  if (!output || typeof output !== 'object') return null;
  const summary = (output as any).summary;
  if (!summary || typeof summary !== 'object') return null;
  if (typeof summary.imported === 'number' && typeof summary.failed === 'number' && typeof summary.skipped === 'number') {
    return summary;
  }
  return null;
}

function flatten(output: unknown): Array<{ status?: string; ok?: boolean }> {
  if (Array.isArray(output)) return output;
  if (!output || typeof output !== 'object') return [];
  if (Array.isArray((output as any).results)) return (output as any).results;
  return [];
}

export function importInboxFiles(dir: string, extensionSet: Set<string>, handler: (absPath: string) => void): number {
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  for (const f of fs.readdirSync(dir)) {
    const abs = path.join(dir, f);
    if (!fs.statSync(abs).isFile()) continue;
    const ext = path.extname(f).toLowerCase();
    if (!extensionSet.has(ext)) continue;
    handler(abs);
    count += 1;
  }
  return count;
}
