export function formatEta(eta: Date | null): string | null {
  if (!eta) return null;
  return eta.toISOString().slice(0, 10);
}

export function formatTracking(trackingNumber: string): string {
  return trackingNumber.replace(/(.{4})/g, '$1 ').trim();
}
