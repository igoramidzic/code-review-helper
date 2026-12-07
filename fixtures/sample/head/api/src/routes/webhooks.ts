import { createHmac, timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import { config } from '../config';
import { pool } from '../db';

interface CarrierEvent {
  id: string;
  trackingNumber: string;
  status: 'in_transit' | 'out_for_delivery' | 'delivered' | 'exception';
  occurredAt: string;
}

export const webhooksRouter = Router();

/**
 * Carriers sign "<timestamp>.<raw body>" with HMAC-SHA256 and send
 * "t=<timestamp>,v1=<hex digest>" in the X-Carrier-Signature header.
 */
export function verifySignature(rawBody: Buffer, header: string | undefined, now = Date.now()): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=') as [string, string]));
  const timestamp = Number(parts.t);
  if (!Number.isFinite(timestamp) || !parts.v1) return false;

  const ageSeconds = Math.abs(now / 1000 - timestamp);
  if (ageSeconds > config.webhookToleranceSeconds) return false;

  const expected = createHmac('sha256', config.webhookSecret).update(`${timestamp}.`).update(rawBody).digest();
  const given = Buffer.from(parts.v1, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

webhooksRouter.post('/:carrier', express.raw({ type: 'application/json', limit: '100kb' }), async (req, res) => {
  const rawBody = req.body as Buffer;
  if (!verifySignature(rawBody, req.header('x-carrier-signature'))) {
    res.status(401).json({ error: 'invalid signature' });
    return;
  }

  const event = JSON.parse(rawBody.toString('utf8')) as CarrierEvent;
  const carrier = req.params.carrier;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // The unique index on (carrier, event_id) makes redelivery a no-op.
    const inserted = await client.query(
      `INSERT INTO shipment_events (carrier, event_id, tracking_number, status, occurred_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (carrier, event_id) DO NOTHING`,
      [carrier, event.id, event.trackingNumber, event.status, event.occurredAt],
    );

    if (inserted.rowCount === 1) {
      // Only move the status forward: carriers do not guarantee delivery order.
      await client.query(
        `UPDATE shipments
            SET status = $1, status_updated_at = $2
          WHERE carrier = $3 AND tracking_number = $4
            AND (status_updated_at IS NULL OR status_updated_at < $2)`,
        [event.status, event.occurredAt, carrier, event.trackingNumber],
      );
    }

    await client.query('COMMIT');
    res.status(inserted.rowCount === 1 ? 201 : 200).json({ duplicate: inserted.rowCount === 0 });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});
