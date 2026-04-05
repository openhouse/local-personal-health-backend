import { XMLParser } from 'fast-xml-parser';

export type TcxLap = { lapIndex: number; durationSeconds?: number; distanceMeters?: number; avgHr?: number };
export type TcxSummary = { startedAt?: string; durationSeconds?: number; distanceMeters?: number; laps: TcxLap[] };

export function parseTcxSummary(xml: string): TcxSummary {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' });
  const p = parser.parse(xml) as any;
  const activity = p?.TrainingCenterDatabase?.Activities?.Activity;
  const lapsRaw = activity?.Lap;
  const lapsArr = Array.isArray(lapsRaw) ? lapsRaw : lapsRaw ? [lapsRaw] : [];
  const laps: TcxLap[] = lapsArr.map((lap: any, i: number) => ({
    lapIndex: i,
    durationSeconds: Number.isFinite(Number(lap?.TotalTimeSeconds)) ? Number(lap?.TotalTimeSeconds) : undefined,
    distanceMeters: Number.isFinite(Number(lap?.DistanceMeters)) ? Number(lap?.DistanceMeters) : undefined,
    avgHr: Number.isFinite(Number(lap?.AverageHeartRateBpm?.Value)) ? Number(lap?.AverageHeartRateBpm?.Value) : undefined
  }));
  const durationSeconds = laps.reduce((acc, l) => acc + (l.durationSeconds ?? 0), 0) || undefined;
  const distanceMeters = laps.reduce((acc, l) => acc + (l.distanceMeters ?? 0), 0) || undefined;
  const startedAt = activity?.Id ? new Date(activity.Id).toISOString() : undefined;

  return { startedAt, durationSeconds, distanceMeters, laps };
}
