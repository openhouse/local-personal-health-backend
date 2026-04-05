import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { loadConfig } from '../../../packages/core/src/config';
import { openDb } from '../../../packages/db/src/db';
import { migrate } from '../../../packages/db/src/migrate';
import { importAppleHealthXml, importCorosFile, importCorosSemanticSnapshot, importScreenMetric } from '../../../packages/core/src/importers';
import {
  getBodyCompositionLatest,
  getDashboardOverview,
  getDashboardRecovery,
  getDashboardTrainingStatus,
  getLatestAssessment,
  getLatestJobRuns,
  getMetricHistory,
  getRanges,
  getStaleness
} from '../../../packages/read-models/src/index';
import { markCountdownStaleness, runDailySync, updateSourceStaleness } from '../../../packages/jobs/src/index';
import { handleWithingsCallback, buildWithingsStartUrl } from '../../../packages/connectors/withings/src/index';

const config = loadConfig();
const db = openDb(config.databasePath);
migrate(db, 'packages/db/migrations');

const app = Fastify({ logger: true });
app.register(multipart);

const triggerDaily = () => runDailySync(db, {
  staleness: (dbx) => {
    const staleRows = updateSourceStaleness(dbx, {
      withings: config.sourceStaleHoursWithings,
      'coros:manual_screen': config.sourceStaleHoursCorosWeb,
      'coros:training_hub_web': config.sourceStaleHoursCorosWeb,
      'apple_health:xml_export': config.sourceStaleHoursAppleHealth,
      'screen_import:manual_screen': config.sourceStaleHoursScreen
    });
    const countdown = markCountdownStaleness(dbx);
    return { staleRows, countdownRowsMarkedStale: countdown };
  }
});

app.get('/health', async () => ({ ok: true }));

app.post('/import/screen-metric', async (req, reply) => reply.send(importScreenMetric(db, './data/raw', req.body)));

app.post('/import/screen-metric/batch', async (req, reply) => {
  const body = req.body as any[];
  const results = body.map((x) => importScreenMetric(db, './data/raw', x));
  reply.send({ count: results.length, results });
});

app.post('/import/coros/semantic-snapshot', async (req, reply) => {
  const body = req.body as any;
  if (!Array.isArray(body.metrics)) return reply.code(400).send({ error: 'metrics[] required' });
  return reply.send(importCorosSemanticSnapshot(db, './data/raw', body));
});

app.post('/import/apple-health/xml', async (req, reply) => {
  const mp = await req.file();
  if (!mp) return reply.code(400).send({ error: 'file missing' });
  return reply.send(importAppleHealthXml(db, './data/raw', await mp.toBuffer(), new Date().toISOString()));
});
app.post('/import/apple-health/json-delta', async () => ({ status: 'stubbed' }));

app.post('/import/coros/files', async (req, reply) => {
  const mp = await req.file();
  if (!mp) return reply.code(400).send({ error: 'file missing' });
  return reply.send(importCorosFile(db, './data/raw', mp.filename, await mp.toBuffer()));
});

app.post('/jobs/daily', async () => ({ jobRunId: triggerDaily() }));
app.post('/jobs/daily-sync', async () => ({ jobRunId: triggerDaily() }));
app.post('/jobs/sync-all', async () => ({ jobRunId: triggerDaily() }));
app.post('/jobs/backfill/:source', async (req) => ({ status: 'stubbed', source: (req.params as any).source }));
app.post('/jobs/coros/training-hub-capture', async () => ({ status: 'disabled_by_default' }));

app.get('/jobs/status', async () => getLatestJobRuns(db, 20));
app.get('/jobs/runs', async () => getLatestJobRuns(db, 20));
app.get('/jobs/runs/:id', async (req) => db.prepare('SELECT * FROM job_runs WHERE id=?').get((req.params as any).id));
app.get('/jobs/latest', async () => getLatestJobRuns(db, 1)[0] ?? null);

app.post('/connect/withings/start', async () => ({ url: buildWithingsStartUrl() }));
app.get('/connect/withings/callback', async (req) => handleWithingsCallback(db, String((req.query as any).code ?? '')));

app.get('/sources/staleness', async () => getStaleness(db));
app.get('/dashboard/overview', async () => getDashboardOverview(db));
app.get('/dashboard/today', async () => getDashboardOverview(db));
app.get('/dashboard/recovery', async () => getDashboardRecovery(db));
app.get('/dashboard/training-status', async () => getDashboardTrainingStatus(db));

app.get('/metrics/:metricId/history', async (req) => getMetricHistory(db, (req.params as any).metricId));
app.get('/ranges/:metricFamily', async (req) => getRanges(db, (req.params as any).metricFamily));
app.get('/assessments/:metricFamily/latest', async (req) => getLatestAssessment(db, (req.params as any).metricFamily));
app.get('/targets/:metricFamily/latest', async (req) => db.prepare('SELECT * FROM target_snapshots WHERE metric_family=? ORDER BY observed_at DESC LIMIT 1').get((req.params as any).metricFamily));
app.get('/workouts', async () => db.prepare('SELECT * FROM workouts ORDER BY started_at DESC').all());
app.get('/workouts/:id', async (req) => db.prepare('SELECT * FROM workouts WHERE id=?').get((req.params as any).id));
app.get('/sleep/sessions', async () => db.prepare('SELECT * FROM sleep_sessions ORDER BY start_at DESC').all());
app.get('/body-composition/latest', async () => getBodyCompositionLatest(db));
app.get('/cards/:cardKey/latest', async (req) => db.prepare('SELECT * FROM card_snapshots WHERE card_key=? ORDER BY observed_at DESC LIMIT 1').get((req.params as any).cardKey));

if (!process.env.VITEST) {
  app.listen({ port: config.port, host: '0.0.0.0' }).catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
}

export { app, db };
