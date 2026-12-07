-- One row per webhook delivery we accepted. The unique constraint is what
-- makes webhook handling idempotent: carriers retry on any non-2xx answer.
CREATE TABLE shipment_events (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    carrier         text NOT NULL,
    event_id        text NOT NULL,
    tracking_number text NOT NULL,
    status          text NOT NULL,
    occurred_at     timestamptz NOT NULL,
    received_at     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT shipment_events_carrier_event_key UNIQUE (carrier, event_id)
);

CREATE INDEX shipment_events_tracking_idx ON shipment_events (carrier, tracking_number, occurred_at DESC);

ALTER TABLE shipments ADD COLUMN status_updated_at timestamptz;

-- Supports the "since" filter of GET /shipments. CONCURRENTLY avoids taking a
-- write lock on shipments, but cannot run inside a transaction block.
CREATE INDEX CONCURRENTLY shipments_status_updated_idx ON shipments (customer_id, status_updated_at);
