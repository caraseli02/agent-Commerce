-- Audited operator stock movements (#845). Append-only ledger for receipt and correction
-- adjustments; sales and reservation releases are not logged in this MVP (owner decision D5).
CREATE TABLE inventory_movements (
  id TEXT PRIMARY KEY CHECK (length(btrim(id)) > 0),
  product_id TEXT NOT NULL REFERENCES checkout_inventory (product_id),
  kind TEXT NOT NULL CHECK (kind IN ('receipt', 'correction')),
  delta INTEGER NOT NULL CHECK (delta <> 0),
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 200),
  actor_id TEXT NOT NULL CHECK (length(btrim(actor_id)) BETWEEN 1 AND 120),
  idempotency_key TEXT NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 128),
  request_fingerprint TEXT NOT NULL CHECK (length(btrim(request_fingerprint)) > 0),
  on_hand_before INTEGER NOT NULL CHECK (on_hand_before >= 0),
  on_hand_after INTEGER NOT NULL CHECK (on_hand_after >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT inventory_movements_idempotency_key_key UNIQUE (idempotency_key),
  CONSTRAINT inventory_movements_kind_matches_delta CHECK (
    (kind = 'receipt' AND delta > 0) OR (kind = 'correction' AND delta < 0)
  ),
  CONSTRAINT inventory_movements_balance_transition CHECK (on_hand_before::bigint + delta = on_hand_after)
);

CREATE INDEX inventory_movements_product_created_idx ON inventory_movements (product_id, created_at DESC, id DESC);

CREATE OR REPLACE FUNCTION reject_inventory_movements_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'inventory_movements is append-only; % is not allowed.', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER inventory_movements_append_only
  BEFORE UPDATE OR DELETE ON inventory_movements
  FOR EACH ROW
  EXECUTE FUNCTION reject_inventory_movements_mutation();
