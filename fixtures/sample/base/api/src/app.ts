import express from 'express';
import { legacyStatusRouter } from './routes/legacy-status';
import { shipmentsRouter } from './routes/shipments';

export function createApp() {
  const app = express();

  app.use(express.json({ limit: '100kb' }));

  app.use('/shipments', shipmentsRouter);
  app.use('/legacy/status', legacyStatusRouter);

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true });
  });

  return app;
}
