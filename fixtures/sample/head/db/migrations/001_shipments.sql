CREATE TABLE shipments (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id     uuid NOT NULL,
    tracking_number text NOT NULL,
    carrier         text NOT NULL,
    status          text NOT NULL DEFAULT 'created',
    eta             timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX shipments_customer_idx ON shipments (customer_id, created_at DESC);
