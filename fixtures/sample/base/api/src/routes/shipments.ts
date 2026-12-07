import { Router } from 'express';
import { query } from '../db';
import { formatEta } from '../utils/format';

interface ShipmentRow {
  id: string;
  tracking_number: string;
  carrier: string;
  status: string;
  eta: Date | null;
}

export const shipmentsRouter = Router();

shipmentsRouter.get('/', async (req, res) => {
  const customerId = String(req.query.customerId ?? '');
  if (!customerId) {
    res.status(400).json({ error: 'customerId is required' });
    return;
  }

  const rows = await query<ShipmentRow>(
    `SELECT id, tracking_number, carrier, status, eta
       FROM shipments
      WHERE customer_id = $1
      ORDER BY created_at DESC
      LIMIT 100`,
    [customerId],
  );

  res.json(
    rows.map((row) => ({
      id: row.id,
      trackingNumber: row.tracking_number,
      carrier: row.carrier,
      status: row.status,
      eta: formatEta(row.eta),
    })),
  );
});
