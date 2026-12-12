-- Manual fulfillment lifecycle (#884). Mutable shipment progress and append-only audit events
-- live separately from checkout_orders.payload_json so commercial snapshots stay byte-identical.
CREATE TABLE order_fulfillment (
  order_id TEXT PRIMARY KEY REFERENCES checkout_orders(id),
  state TEXT NOT NULL CHECK (state IN ('Processing', 'Packaging', 'Dispatched', 'Delivered')),
  version INTEGER NOT NULL CHECK (version >= 1),
  tracking_provider TEXT,
  tracking_number TEXT,
  shipment_reference TEXT,
  updated_by TEXT NOT NULL CHECK (length(btrim(updated_by)) BETWEEN 1 AND 120),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT order_fulfillment_dispatched_requires_tracking CHECK (
    state NOT IN ('Dispatched', 'Delivered')
    OR (tracking_number IS NOT NULL AND length(btrim(tracking_number)) > 0)
  )
);

CREATE TABLE order_fulfillment_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES order_fulfillment(order_id),
  event_type TEXT NOT NULL CHECK (event_type IN ('initialized', 'transition', 'attention_resolved')),
  from_state TEXT CHECK (from_state IS NULL OR from_state IN ('Processing', 'Packaging', 'Dispatched', 'Delivered')),
  to_state TEXT NOT NULL CHECK (to_state IN ('Processing', 'Packaging', 'Dispatched', 'Delivered')),
  version INTEGER NOT NULL CHECK (version >= 1),
  actor_id TEXT NOT NULL CHECK (length(btrim(actor_id)) BETWEEN 1 AND 120),
  idempotency_key TEXT UNIQUE CHECK (
    event_type = 'initialized'
    OR (idempotency_key IS NOT NULL AND length(btrim(idempotency_key)) BETWEEN 1 AND 128)
  ),
  request_fingerprint TEXT NOT NULL,
  tracking_provider TEXT,
  tracking_number TEXT,
  shipment_reference TEXT,
  note TEXT,
  attention_signal_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (order_id, version),
  CONSTRAINT order_fulfillment_events_state_shape CHECK (
    (event_type = 'initialized' AND from_state IS NULL AND to_state = 'Processing' AND version = 1)
    OR (event_type = 'transition' AND from_state IS NOT NULL AND from_state <> to_state)
    OR (event_type = 'attention_resolved' AND from_state IS NOT NULL AND from_state = to_state)
  )
);

CREATE UNIQUE INDEX order_fulfillment_initialized_once_idx
  ON order_fulfillment_events (order_id)
  WHERE event_type = 'initialized';

CREATE INDEX order_fulfillment_events_order_version_idx
  ON order_fulfillment_events (order_id, version);
