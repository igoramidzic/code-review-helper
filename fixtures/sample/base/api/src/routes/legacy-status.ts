import { Router } from 'express';
import { config } from '../config';
import { query } from '../db';

export const legacyStatusRouter = Router();

// Polls the carrier for one shipment and stores the answer.
// Called by a cron job every five minutes for every open shipment.
legacyStatusRouter.post('/refresh/:id', async (req, res) => {
  const [shipment] = await query<{ tracking_number: string }>(
    'SELECT tracking_number FROM shipments WHERE id = $1',
    [req.params.id],
  );
  if (!shipment) {
    res.status(404).end();
    return;
  }

  const response = await fetch(`${config.carrierApiBase}/track/${shipment.tracking_number}`);
  const body = (await response.json()) as { status: string };

  await query('UPDATE shipments SET status = $1 WHERE id = $2', [body.status, req.params.id]);
  res.json({ status: body.status });
});
