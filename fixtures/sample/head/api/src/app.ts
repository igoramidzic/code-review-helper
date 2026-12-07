import express from 'express';
import { shipmentsRouter } from './routes/shipments';
import { webhooksRouter } from './routes/webhooks';

export function createApp() {
  const app = express();

  // Webhooks must be mounted before express.json(): signature checks need the
  // exact bytes the carrier sent, and the JSON parser would consume them.
  app.use('/webhooks', webhooksRouter);

  app.use(express.json({ limit: '100kb' }));

  app.use('/shipments', shipmentsRouter);

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true });
  });

  return app;
}
