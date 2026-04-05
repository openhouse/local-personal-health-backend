import fs from 'node:fs';
import { loadConfig } from '../../../packages/core/src/config';
import { openDb } from '../../../packages/db/src/db';
import { migrate } from '../../../packages/db/src/migrate';
import { importInboxFiles, markCountdownStaleness, runDailySync, updateSourceStaleness } from '../../../packages/jobs/src/index';
import { importAppleHealthXml, importCorosFile, importCorosSemanticSnapshot, importScreenMetric, readJsonFile } from '../../../packages/core/src/importers';

const config = loadConfig();
const db = openDb(config.databasePath);
migrate(db, 'packages/db/migrations');

const id = runDailySync(db, {
  apple_health_xml: () => importInboxFiles('./data/import-inbox/apple-health', new Set(['.xml']), (file) => importAppleHealthXml(db, './data/raw', fs.readFileSync(file), new Date().toISOString())),
  coros_files: () => importInboxFiles('./data/import-inbox/coros', new Set(['.fit', '.tcx', '.zip']), (file) => importCorosFile(db, './data/raw', file, fs.readFileSync(file))),
  screen_metrics: () => importInboxFiles('./data/import-inbox/screens', new Set(['.json']), (file) => {
    const payload = readJsonFile(file);
    if (Array.isArray(payload.metrics)) importCorosSemanticSnapshot(db, './data/raw', payload);
    else importScreenMetric(db, './data/raw', payload);
  }),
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
