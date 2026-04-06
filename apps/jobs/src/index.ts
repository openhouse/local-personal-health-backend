import fs from 'node:fs';
import { loadConfig } from '../../../packages/core/src/config';
import { openDb } from '../../../packages/db/src/db';
import { migrate } from '../../../packages/db/src/migrate';
import { importInboxFiles, markCountdownStaleness, runDailySync, updateSourceStaleness } from '../../../packages/jobs/src/index';
import { importAppleHealthInboxFile, importCorosFile, importCorosSemanticSnapshot, importScreenMetric, readJsonFile } from '../../../packages/core/src/importers';

const config = loadConfig();
const db = openDb(config.databasePath);
migrate(db, 'packages/db/migrations');

const id = runDailySync(db, {
  apple_health_xml: () => {
    const results: any[] = [];
    importInboxFiles('./data/import-inbox/apple-health', new Set(['.xml']), (file) => {
      results.push(importAppleHealthInboxFile(db, './data/raw', file, new Date().toISOString()));
    });
    return { results };
  },
  coros_files: () => {
    const results: any[] = [];
    importInboxFiles('./data/import-inbox/coros', new Set(['.fit', '.tcx', '.zip']), (file) => {
      try {
        results.push({ file, ok: true, result: importCorosFile(db, './data/raw', file, fs.readFileSync(file)) });
      } catch (error) {
        results.push({ file, ok: false, error: String(error) });
      }
    });
    return { results };
  },
  screen_metrics: () => {
    const results: any[] = [];
    importInboxFiles('./data/import-inbox/screens', new Set(['.json']), (file) => {
      try {
        const payload = readJsonFile(file);
        const result = Array.isArray(payload.metrics)
          ? importCorosSemanticSnapshot(db, './data/raw', payload)
          : importScreenMetric(db, './data/raw', payload);
        results.push({ file, ok: true, result });
      } catch (error) {
        results.push({ file, ok: false, error: String(error) });
      }
    });
    return { results };
  },
  staleness: () => ({
    sourceRows: updateSourceStaleness(db, {
      withings: config.sourceStaleHoursWithings,
      'coros:manual_screen': config.sourceStaleHoursCorosWeb,
      'coros:training_hub_web': config.sourceStaleHoursCorosWeb,
      'apple_health:xml_export': config.sourceStaleHoursAppleHealth,
      'screen_import:manual_screen': config.sourceStaleHoursScreen
    }),
    countdownRowsMarkedStale: markCountdownStaleness(db)
  })
});

console.log(`daily job completed: ${id}`);
