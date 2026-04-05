import { screenMetricPayloadSchema, type ScreenMetricPayload } from '../../../core/src/domain';

export function parseScreenMetricPayload(input: unknown): ScreenMetricPayload {
  return screenMetricPayloadSchema.parse(input);
}
