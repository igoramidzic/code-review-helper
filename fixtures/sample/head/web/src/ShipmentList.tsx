import { useShipments } from './useShipments';

const STATUS_LABELS: Record<string, string> = {
  created: 'Label created',
  in_transit: 'In transit',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  exception: 'Problem with delivery',
};

export function ShipmentList({ customerId }: { customerId: string }) {
  const { shipments, error } = useShipments(customerId);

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
            <td>
              <span className={`status status-${s.status}`}>{STATUS_LABELS[s.status] ?? s.status}</span>
            </td>
            <td>{s.eta ?? 'unknown'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
