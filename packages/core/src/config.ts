import 'dotenv/config';

export type AppConfig = {
  appTimezone: string;
  databasePath: string;
  port: number;
  dailySyncCron: string;
  enableWithings: boolean;
  enableAppleHealthXml: boolean;
  enableAppleHealthCompanion: boolean;
  enableCorosFiles: boolean;
  enableCorosTrainingHubCapture: boolean;
  enableScreenMetricsImport: boolean;
  corosTrainingHubProfileDir: string;
  corosTrainingHubCaptureMode: string;
  sourceStaleHoursWithings: number;
  sourceStaleHoursCorosWeb: number;
  sourceStaleHoursAppleHealth: number;
  sourceStaleHoursScreen: number;
};

const bool = (name: string, fallback: boolean): boolean => {
  const v = process.env[name];
  if (v === undefined) return fallback;
  return v.toLowerCase() === 'true';
};

const num = (name: string, fallback: number): number => {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export function loadConfig(): AppConfig {
  return {
    appTimezone: process.env.APP_TIMEZONE ?? 'local',
    databasePath: process.env.DATABASE_PATH ?? './data/derived/health.db',
    port: num('PORT', 3000),
    dailySyncCron: process.env.DAILY_SYNC_CRON ?? '15 5 * * *',
    enableWithings: bool('ENABLE_WITHINGS', true),
    enableAppleHealthXml: bool('ENABLE_APPLE_HEALTH_XML', true),
    enableAppleHealthCompanion: bool('ENABLE_APPLE_HEALTH_COMPANION', false),
    enableCorosFiles: bool('ENABLE_COROS_FILES', true),
    enableCorosTrainingHubCapture: bool('ENABLE_COROS_TRAINING_HUB_CAPTURE', false),
    enableScreenMetricsImport: bool('ENABLE_SCREEN_METRICS_IMPORT', true),
    corosTrainingHubProfileDir: process.env.COROS_TRAINING_HUB_PROFILE_DIR ?? './data/browser-profiles/coros',
    corosTrainingHubCaptureMode: process.env.COROS_TRAINING_HUB_CAPTURE_MODE ?? 'network-first',
    sourceStaleHoursWithings: num('SOURCE_STALE_HOURS_WITHINGS', 36),
    sourceStaleHoursCorosWeb: num('SOURCE_STALE_HOURS_COROS_WEB', 36),
    sourceStaleHoursAppleHealth: num('SOURCE_STALE_HOURS_APPLE_HEALTH', 48),
    sourceStaleHoursScreen: num('SOURCE_STALE_HOURS_SCREEN', 48)
  };
}
