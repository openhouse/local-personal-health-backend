import { loadConfig } from '../../../packages/core/src/config';
import { openDb } from '../../../packages/db/src/db';
import { migrate } from '../../../packages/db/src/migrate';
import { markCountdownStaleness, runDailySync, updateSourceStaleness } from '../../../packages/jobs/src/index';
import { importAppleHealthInbox, importCorosInbox, importScreenMetricsInbox } from '../../../packages/jobs/src/inboxSync';

const config = loadConfig();
const db = openDb(config.databasePath);
migrate(db, 'packages/db/migrations');

const id = runDailySync(db, {
  apple_health_xml: () => {
    return importAppleHealthInbox(db, './data/raw', './data/import-inbox/apple-health', new Date().toISOString());
  },
  coros_files: () => {
    return importCorosInbox(db, './data/raw', './data/import-inbox/coros');
  },
  screen_metrics: () => {
    return importScreenMetricsInbox(db, './data/raw', './data/import-inbox/screens');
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
