import { z } from 'zod';

export const sourceAppSchema = z.enum(['withings', 'coros', 'apple_health', 'screen_import']);
export const sourceSurfaceSchema = z.enum([
  'api',
  'export_file',
  'support_export',
  'web_app',
  'mobile_app',
  'xml_export',
  'companion_app',
  'manual',
  'training_hub_web',
  'manual_screen'
]);
export const captureMethodSchema = z.enum([
  'official_api',
  'official_webhook',
  'official_export_file',
  'official_support_export',
  'apple_health_xml_export',
  'healthkit_companion_delta',
  'coros_training_hub_network',
  'coros_training_hub_dom',
  'structured_app_snapshot',
  'ocr_assisted_snapshot',
  'manual_entry',
  'derived',
  'manual_json',
  'api',
  'oauth_poll',
  'file_watch',
  'healthkit_push',
  'web_network',
  'web_dom'
]);
export const stabilityTierSchema = z.enum(['stable', 'fallback', 'brittle']);

export const metricFamilies = [
  'weight','bmi','body_fat_pct','fat_mass','fat_free_mass','muscle_mass','lean_mass_pct','bone_mass','water_mass',
  'hrv_ms','resting_hr','sleep_duration','time_in_bed','rem_duration','light_sleep_duration','deep_sleep_duration','awake_duration',
  'recovery_pct','recovery_hours_remaining','recovery_target_at','training_load','recommended_training_load_min','recommended_training_load_max',
  'load_impact','base_fitness','intensity_trend_pct','running_fitness','workout_distance','workout_duration','workout_pace','workout_effort_pace',
  'workout_avg_hr','workout_elev_gain','seven_day_training_load'
] as const;

export const metricFamilySchema = z.enum(metricFamilies);
export type MetricFamily = z.infer<typeof metricFamilySchema>;

export const screenMetricPayloadSchema = z.object({
  source_app: z.string(),
  source_surface: sourceSurfaceSchema,
  capture_method: captureMethodSchema,
  capture_confidence: z.number().min(0).max(1).default(0.95),
  stability_tier: stabilityTierSchema.optional(),
  observed_at: z.string().datetime(),
  reported_as_of: z.string().datetime().optional(),
  card_key: z.string().optional(),
  screen_name: z.string().optional(),
  metric_family: metricFamilySchema,
  value_number: z.number().optional(),
  value_duration_seconds: z.number().int().nonnegative().optional(),
  value_text: z.string().optional(),
  unit: z.string().optional(),
  remaining_seconds: z.number().int().nonnegative().optional(),
  target_label: z.string().optional(),
  target_at: z.string().datetime().optional(),
  status_label: z.string().optional(),
  recommendation_text: z.string().optional(),
  range_set_name: z.string().optional(),
  bands: z.array(z.object({
    label: z.string(),
    min_value: z.number().nullable().optional(),
    max_value: z.number().nullable().optional(),
    unit: z.string().optional(),
    inclusive_min: z.boolean().default(true),
    inclusive_max: z.boolean().default(true),
    sort_order: z.number().int()
  })).optional(),
  notes: z.string().optional(),
  screenshot_path: z.string().optional()
});

export type ScreenMetricPayload = z.infer<typeof screenMetricPayloadSchema>;
