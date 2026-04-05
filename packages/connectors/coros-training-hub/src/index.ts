export function captureTrainingHubIfEnabled(enabled: boolean) {
  if (!enabled) return { status: 'disabled' };
  return { status: 'stubbed' };
}
