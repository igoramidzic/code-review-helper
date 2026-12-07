import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifySignature } from '../src/routes/webhooks';

const SECRET = process.env.WEBHOOK_SECRET!;

function sign(body: string, timestamp: number, secret = SECRET): string {
  const digest = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${digest}`;
}

describe('verifySignature', () => {
  const body = JSON.stringify({ id: 'evt_1', trackingNumber: 'ZX123', status: 'delivered', occurredAt: '2026-11-02T10:00:00Z' });
  const now = Date.parse('2026-11-02T10:00:30Z');
  const timestamp = Math.floor(now / 1000) - 30;

  it('accepts a correctly signed body', () => {
    expect(verifySignature(Buffer.from(body), sign(body, timestamp), now)).toBe(true);
  });

  it('rejects a body signed with another secret', () => {
    expect(verifySignature(Buffer.from(body), sign(body, timestamp, 'wrong'), now)).toBe(false);
  });

  it('rejects a body that was modified after signing', () => {
    expect(verifySignature(Buffer.from(body.replace('delivered', 'exception')), sign(body, timestamp), now)).toBe(false);
  });

  it('rejects a delivery older than the tolerance window', () => {
    const old = timestamp - 3600;
    expect(verifySignature(Buffer.from(body), sign(body, old), now)).toBe(false);
  });

  it('rejects a missing or malformed header', () => {
    expect(verifySignature(Buffer.from(body), undefined, now)).toBe(false);
    expect(verifySignature(Buffer.from(body), 'v1=abc', now)).toBe(false);
  });
});
