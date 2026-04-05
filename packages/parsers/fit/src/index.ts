export type WorkoutSummary = { startedAt?: string; durationSeconds?: number; distanceMeters?: number; laps?: Array<{ lapIndex: number; durationSeconds?: number; distanceMeters?: number; avgHr?: number }> };

export function parseFitSummary(_bytes: Buffer): WorkoutSummary {
  // FIT decoding intentionally deferred in Milestone 1.
  return { laps: [] };
}
