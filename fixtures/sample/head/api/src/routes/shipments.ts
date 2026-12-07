import { Router } from 'express';
import { query } from '../db';
import { formatEta } from '../lib/format';

interface ShipmentRow {
  id: string;
  tracking_number: string;
  carrier: string;
  status: string;
  status_updated_at: Date | null;
  eta: Date | null;
}

export const shipmentsRouter = Router();

shipmentsRouter.get('/', async (req, res) => {
  const customerId = String(req.query.customerId ?? '');
  if (!customerId) {
    res.status(400).json({ error: 'customerId is required' });
    return;
  }

  // "since" lets the web client poll cheaply: only rows whose status changed
  // after the given instant are returned.
  const since = req.query.since ? new Date(String(req.query.since)) : null;
  if (since && Number.isNaN(since.getTime())) {
    res.status(400).json({ error: 'since must be an ISO 8601 timestamp' });
    return;
  }

  const rows = await query<ShipmentRow>(
    `SELECT id, tracking_number, carrier, status, status_updated_at, eta
       FROM shipments
      WHERE customer_id = $1
        AND ($2::timestamptz IS NULL OR status_updated_at > $2)
      ORDER BY created_at DESC
      LIMIT 100`,
    [customerId, since],
  );

  res.json(
    rows.map((row) => ({
      id: row.id,
      trackingNumber: row.tracking_number,
      carrier: row.carrier,
      status: row.status,
      statusUpdatedAt: row.status_updated_at?.toISOString() ?? null,
      eta: formatEta(row.eta),
    })),
  );
});
