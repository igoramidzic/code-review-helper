import { useEffect, useRef, useState } from 'react';
import { fetchShipments, type Shipment } from './api';

const POLL_INTERVAL_MS = 15_000;

/**
 * Loads a customer's shipments once, then polls for status changes.
 * Only rows that changed since the last poll are fetched and merged in.
 */
export function useShipments(customerId: string) {
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const lastSeen = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    lastSeen.current = null;
    setShipments([]);

    async function load() {
      try {
        const since = lastSeen.current ?? undefined;
        const rows = await fetchShipments(customerId, { since, signal: controller.signal });
        setError(null);
        setShipments((current) => (since ? merge(current, rows) : rows));
        for (const row of rows) {
          if (row.statusUpdatedAt && (!lastSeen.current || row.statusUpdatedAt > lastSeen.current)) {
            lastSeen.current = row.statusUpdatedAt;
          }
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setError((err as Error).message);
      }
    }

    void load();
    const timer = setInterval(load, POLL_INTERVAL_MS);

    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [customerId]);

  return { shipments, error };
}

function merge(current: Shipment[], changed: Shipment[]): Shipment[] {
  const byId = new Map(changed.map((s) => [s.id, s]));
  return current.map((s) => byId.get(s.id) ?? s);
}
