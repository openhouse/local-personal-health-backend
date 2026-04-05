# local-personal-health-backend

Local-first Node/TypeScript backend for personal health data with provenance-first storage.

## What the system stores (separately on purpose)
- **raw_artifacts**: immutable capture events from each source/surface/method.
- **source_observations**: extracted values as the source reported them.
- **normalized_observations**: canonicalized values linked back to source observations.
- **interpretation_snapshots**: vendor labels/statuses (e.g., Maintaining, Reduced).
- **target_snapshots**: countdown/target semantics (e.g., 27h remaining + derived `target_at`).
- **range_sets / range_bands**: source recommendation bands and their versions/signatures.
- **assessments**: linkage of observations to interpretation/targets/range-band matches.

This separation preserves provenance and keeps rebuildability intact.

## Current Milestone-1 status
Implemented now:
- pnpm/TypeScript monorepo scaffold with API + CLI/jobs entrypoints.
- SQLite WAL migrations including provenance-first tables and additive fixups.
- `.env` loading + centralized config.
- Raw artifact file content-addressing on disk while preserving per-capture DB rows.
- Idempotent imports for screen metrics, semantic snapshots, Apple Health XML, and TCX/FIT file ingest scaffold.
- Semantic snapshot fan-out with shared provenance (1 raw artifact + 1 semantic snapshot + N linked observations).
- Countdown modeling with derived `target_at` and stale marking.
- Range set signature reuse/versioning.
- Domain projections for body composition, sleep sessions, workouts/laps.
- Daily sync lock/partial-failure orchestration with staleness updates.
- Query-backed read models for recovery/training/body composition/staleness/jobs.

Still stubbed (intentional this pass):
- Full Withings OAuth token exchange + endpoint sync.
- COROS browser automation capture (scaffold only, disabled by default).
- Apple Health companion delta transport.
- Deep FIT binary parsing and OCR pipelines.

## Quick start
1. `pnpm install`
2. `cp .env.example .env`
3. `pnpm db:migrate`
4. `pnpm test`
5. `pnpm dev`

## Main commands
- `pnpm db:migrate`
- `pnpm sync:daily`
- `pnpm sync:all`
- `pnpm jobs:daily`
- `pnpm test`
- `pnpm build`

## API highlights
- Imports:
  - `POST /import/screen-metric`
  - `POST /import/coros/semantic-snapshot`
  - `POST /import/apple-health/xml`
  - `POST /import/coros/files`
- Jobs:
  - `POST /jobs/daily`
  - `POST /jobs/daily-sync`
  - `POST /jobs/sync-all`
  - `GET /jobs/latest`
- Read endpoints:
  - `GET /dashboard/recovery`
  - `GET /dashboard/training-status`
  - `GET /dashboard/overview`
  - `GET /body-composition/latest`
  - `GET /sleep/sessions`
  - `GET /workouts`
  - `GET /assessments/:metricFamily/latest`
  - `GET /ranges/:metricFamily`
  - `GET /sources/staleness`
