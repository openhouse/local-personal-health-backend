import { loadConfig } from '../../../packages/core/src/config';
import { openDb } from '../../../packages/db/src/db';
import { migrate } from '../../../packages/db/src/migrate';
import { markCountdownStaleness, runDailySync, updateSourceStaleness } from '../../../packages/jobs/src/index';
import { importAppleHealthInbox, importCorosInbox, importScreenMetricsInbox } from '../../../packages/jobs/src/inboxSync';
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
      const output = importAppleHealthInbox(db, './data/raw', './data/import-inbox/apple-health', new Date().toISOString());
      const { summary } = output;
      const healthDataFiles = output.formatCounts.healthData;
      const cdaFiles = output.formatCounts.cda;
      console.log(`apple-health inbox: found=${summary.found} imported=${summary.imported} failed=${summary.failed} skipped=${summary.skipped} (HealthData=${healthDataFiles}, CDA=${cdaFiles})`);
      return output;
    },
    coros_files: () => {
      if (!config.enableCorosFiles) return { status: 'disabled' };
      const output = importCorosInbox(db, './data/raw', './data/import-inbox/coros');
      const { summary } = output;
      console.log(`coros inbox: found=${summary.found} imported=${summary.imported} failed=${summary.failed} skipped=${summary.skipped}`);
      return output;
    },
    screen_metrics: () => {
      if (!config.enableScreenMetricsImport) return { status: 'disabled' };
      const output = importScreenMetricsInbox(db, './data/raw', './data/import-inbox/screens');
      const { summary } = output;
      console.log(`screens inbox: found=${summary.found} imported=${summary.imported} failed=${summary.failed} skipped=${summary.skipped}`);
      return output;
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
