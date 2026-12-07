import { useEffect, useState } from 'react';
import { fetchShipments, type Shipment } from './api';

export function ShipmentList({ customerId }: { customerId: string }) {
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchShipments(customerId)
      .then(setShipments)
      .catch((err: Error) => setError(err.message));
  }, [customerId]);

  if (error) return <p role="alert">{error}</p>;

  return (
    <table>
      <thead>
        <tr>
          <th>Tracking number</th>
          <th>Carrier</th>
          <th>Status</th>
          <th>ETA</th>
        </tr>
      </thead>
      <tbody>
        {shipments.map((s) => (
          <tr key={s.id}>
            <td>{s.trackingNumber}</td>
            <td>{s.carrier}</td>
            <td>{s.status}</td>
            <td>{s.eta ?? 'unknown'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
