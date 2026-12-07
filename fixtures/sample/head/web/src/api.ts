export interface Shipment {
  id: string;
  trackingNumber: string;
  carrier: string;
  status: string;
  statusUpdatedAt: string | null;
  eta: string | null;
}

export async function fetchShipments(customerId: string, options: { since?: string; signal?: AbortSignal } = {}): Promise<Shipment[]> {
  const params = new URLSearchParams({ customerId });
  if (options.since) params.set('since', options.since);
  const response = await fetch(`/api/shipments?${params}`, { signal: options.signal });
  if (!response.ok) throw new Error(`Failed to load shipments (${response.status})`);
  return (await response.json()) as Shipment[];
}
