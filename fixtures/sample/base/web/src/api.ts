export interface Shipment {
  id: string;
  trackingNumber: string;
  carrier: string;
  status: string;
  eta: string | null;
}

export async function fetchShipments(customerId: string): Promise<Shipment[]> {
  const response = await fetch(`/api/shipments?customerId=${encodeURIComponent(customerId)}`);
  if (!response.ok) throw new Error(`Failed to load shipments (${response.status})`);
  return (await response.json()) as Shipment[];
}
