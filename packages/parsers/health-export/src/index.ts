import { XMLParser } from 'fast-xml-parser';

export type HealthObservation = {
  metricKey: string;
  observedAt: string;
  valueNumber?: number;
  unit?: string;
  startAt?: string;
  endAt?: string;
};

function stripDoctype(xml: string): string {
  return xml
    .replace(/<!DOCTYPE[\s\S]*?\]\s*>/i, '')
    .replace(/<!DOCTYPE[\s\S]*?>/i, '');
}

export function parseAppleHealthXml(xml: string): HealthObservation[] {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    processEntities: false
  });
  const sanitizedXml = stripDoctype(xml);
  const parsed = parser.parse(sanitizedXml) as any;
  const records = parsed?.HealthData?.Record;
  const list = Array.isArray(records) ? records : records ? [records] : [];
  return list.flatMap((rec: any) => {
    const type = String(rec.type ?? '');
    const startDateRaw = String(rec.startDate ?? rec.creationDate ?? rec.endDate ?? '');
    const endDateRaw = String(rec.endDate ?? startDateRaw);
    const startDate = new Date(startDateRaw);
    const endDate = new Date(endDateRaw);
    const value = Number(rec.value);
    const unit = String(rec.unit ?? '');

    if (type.includes('HeartRateVariabilitySDNN')) return [{ metricKey: 'hrv_ms', observedAt: startDate.toISOString(), valueNumber: value, unit }];
    if (type.includes('RestingHeartRate')) return [{ metricKey: 'resting_hr', observedAt: startDate.toISOString(), valueNumber: value, unit }];
    if (type.includes('BodyMass')) return [{ metricKey: 'weight', observedAt: startDate.toISOString(), valueNumber: value, unit }];
    if (type.includes('BodyFatPercentage')) {
      const normalizedPct = unit.includes('%') ? value : value <= 1 ? value * 100 : value;
      return [{ metricKey: 'body_fat_pct', observedAt: startDate.toISOString(), valueNumber: normalizedPct, unit: 'percent' }];
    }
    if (type.includes('SleepAnalysis') && String(rec.value).includes('Asleep')) {
      const seconds = Math.max(0, Math.round((endDate.getTime() - startDate.getTime()) / 1000));
      return [{ metricKey: 'sleep_duration', observedAt: startDate.toISOString(), startAt: startDate.toISOString(), endAt: endDate.toISOString(), valueNumber: seconds, unit: 'seconds' }];
    }
    return [];
  });
}
