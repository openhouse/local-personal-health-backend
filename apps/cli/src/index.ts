import fs from 'node:fs';
import { loadConfig } from '../../../packages/core/src/config';
import { openDb } from '../../../packages/db/src/db';
import { migrate } from '../../../packages/db/src/migrate';
import { importInboxFiles, markCountdownStaleness, runDailySync, updateSourceStaleness } from '../../../packages/jobs/src/index';
import { importAppleHealthXml, importCorosFile, importCorosSemanticSnapshot, importScreenMetric, readJsonFile } from '../../../packages/core/src/importers';
import { runWithingsIncrementalSyncStub } from '../../../packages/connectors/withings/src/index';

const config = loadConfig();
const db = openDb(config.databasePath);
const command = process.argv[2];

function cmdMigrate() {
  migrate(db, 'packages/db/migrations');
  console.log('migrations applied');
}

function cmdSyncAll() {
  migrate(db, 'packages/db/migrations');
  const id = runDailySync(db, {
    preflight: () => ({ cron: config.dailySyncCron }),
    withings: () => {
      if (config.enableWithings) return runWithingsIncrementalSyncStub(db);
      return { status: 'disabled' };
    },
    apple_health_xml: () => {
      if (!config.enableAppleHealthXml) return { status: 'disabled' };
      const results: any[] = [];
      importInboxFiles('./data/import-inbox/apple-health', new Set(['.xml']), (file) => {
        try {
          results.push({ file, ok: true, result: importAppleHealthXml(db, './data/raw', fs.readFileSync(file), new Date().toISOString()) });
        } catch (error) {
          results.push({ file, ok: false, error: String(error) });
        }
      });
      return results;
    },
    coros_files: () => {
      if (!config.enableCorosFiles) return { status: 'disabled' };
      const results: any[] = [];
      importInboxFiles('./data/import-inbox/coros', new Set(['.fit', '.tcx', '.zip']), (file) => {
        try {
          results.push({ file, ok: true, result: importCorosFile(db, './data/raw', file, fs.readFileSync(file)) });
        } catch (error) {
          results.push({ file, ok: false, error: String(error) });
        }
      });
      return results;
    },
    screen_metrics: () => {
      if (!config.enableScreenMetricsImport) return { status: 'disabled' };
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
      return results;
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
  console.log(`sync run ${id}`);
}

function cmdRebuildReadModels() {
  console.log('read models are query-backed in this milestone');
}

switch (command) {
  case 'db:migrate':
    cmdMigrate();
    break;
  case 'sync:all':
    cmdSyncAll();
    break;
  case 'db:rebuild-read-models':
    cmdRebuildReadModels();
    break;
  default:
    console.error('unknown command');
    process.exit(1);
}
