import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DB } from '../../db/src/db';
import { importAppleHealthInboxFile, importCorosFile, importCorosSemanticSnapshot, importScreenMetric, readJsonFile } from '../../core/src/importers';

export type ImportResult = { file: string; status: 'imported' | 'failed' | 'skipped'; message?: string; [key: string]: unknown };

export function summarizeResults(results: Array<{ status?: string; ok?: boolean }>) {
  return {
    found: results.length,
    imported: results.filter((r) => r.status === 'imported' || r.ok === true).length,
    failed: results.filter((r) => r.status === 'failed' || r.ok === false).length,
    skipped: results.filter((r) => r.status === 'skipped').length
  };
}

export function listInboxFiles(dir: string, extensionSet: Set<string>, recursive = false): string[] {
  if (!fs.existsSync(dir)) return [];
  const found: string[] = [];
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop()!;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (recursive) stack.push(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (extensionSet.has(ext)) found.push(abs);
    }
  }
  return found.sort((a, b) => a.localeCompare(b));
}

function listZipEntries(zipFile: string): string[] {
  const output = execFileSync('unzip', ['-Z1', zipFile], { encoding: 'utf8' });
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function readZipEntry(zipFile: string, entryName: string): Buffer {
  return execFileSync('unzip', ['-p', zipFile, entryName], { encoding: 'buffer', maxBuffer: 1024 * 1024 * 64 }) as Buffer;
}

function hasSiblingExpandedDirectory(zipFile: string): boolean {
  const expandedDir = zipFile.slice(0, -path.extname(zipFile).length);
  if (!fs.existsSync(expandedDir) || !fs.statSync(expandedDir).isDirectory()) return false;
  return listInboxFiles(expandedDir, new Set(['.tcx', '.fit']), true).length > 0;
}

export function importAppleHealthInbox(db: DB, rawRoot: string, inboxDir: string, observedAt: string) {
  const results = listInboxFiles(inboxDir, new Set(['.xml']), false).map((file) => importAppleHealthInboxFile(db, rawRoot, file, observedAt));
  const summary = summarizeResults(results);
  const healthDataFiles = results.filter((r) => r.format === 'health_data').length;
  const cdaFiles = results.filter((r) => r.format === 'cda').length;
  return { summary, results, formatCounts: { healthData: healthDataFiles, cda: cdaFiles } };
}

export function importCorosInbox(db: DB, rawRoot: string, inboxDir: string) {
  const results: ImportResult[] = [];

  for (const file of listInboxFiles(inboxDir, new Set(['.fit', '.tcx']), true)) {
    try {
      const imported = importCorosFile(db, rawRoot, file, fs.readFileSync(file));
      results.push({ file, status: imported.status, message: imported.message, result: imported });
    } catch (error) {
      results.push({ file, status: 'failed', message: 'failed to import workout file', error: String(error) });
    }
  }

  for (const zipFile of listInboxFiles(inboxDir, new Set(['.zip']), true)) {
    if (hasSiblingExpandedDirectory(zipFile)) {
      results.push({ file: zipFile, status: 'skipped', message: 'skipped archive: matching extracted folder detected' });
      continue;
    }
    try {
      const entries = listZipEntries(zipFile).filter((entry) => {
        const ext = path.extname(entry).toLowerCase();
        return ext === '.tcx' || ext === '.fit';
      });
      if (entries.length === 0) {
        results.push({ file: zipFile, status: 'skipped', message: 'skipped archive: no .tcx/.fit workout entries found' });
        continue;
      }
      for (const entry of entries) {
        try {
          const bytes = readZipEntry(zipFile, entry);
          const imported = importCorosFile(db, rawRoot, `${zipFile}#${entry}`, bytes);
          results.push({
            file: `${zipFile}#${entry}`,
            status: imported.status,
            message: imported.message,
            archive: zipFile,
            entry,
            result: imported
          });
        } catch (error) {
          results.push({
            file: `${zipFile}#${entry}`,
            status: 'failed',
            message: 'failed to import workout entry from archive',
            archive: zipFile,
            entry,
            error: String(error)
          });
        }
      }
    } catch (error) {
      results.push({ file: zipFile, status: 'failed', message: 'failed to inspect archive', error: String(error) });
    }
  }

  return { summary: summarizeResults(results), results };
}

export function importScreenMetricsInbox(db: DB, rawRoot: string, inboxDir: string) {
  const results: ImportResult[] = [];
  for (const file of listInboxFiles(inboxDir, new Set(['.json']), false)) {
    try {
      const payload = readJsonFile(file);
      const result = Array.isArray(payload.metrics)
        ? importCorosSemanticSnapshot(db, rawRoot, payload)
        : importScreenMetric(db, rawRoot, payload);
      results.push({ file, status: 'imported', result });
    } catch (error) {
      results.push({ file, status: 'failed', error: String(error) });
    }
  }
  return { summary: summarizeResults(results), results };
}
