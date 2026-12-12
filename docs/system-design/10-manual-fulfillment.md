# System Design #10 — Durable Manual Fulfillment Lifecycle and Operator Tracking

Status: Implemented (#884)  
Date: 2026-12-07

## Purpose

Provide a durable, versioned, server-authoritative manual shipment lifecycle (`server/domain/fulfillment/`) and operator HTTP boundary (`GET` and `POST /api/operator/orders/:id/fulfillment`) without mutating `checkout_orders.payload_json` or coupling payment finalization to fulfillment transitions. This contract is consumed by admin action wiring (#805), EasyPost test-mode integration (#886), and transactional outbox notifications (#888).

---

## 1. Lifecycle and Invariants

- **States (`types/fulfillment/index.ts`, `server/domain/fulfillment/contracts.ts`):** `Processing` → `Packaging` → `Dispatched` → `Delivered`. `Completed` is unused in this MVP.
- **Allowed forward-only transitions (`allowedFulfillmentTransitions`):**
  - `Processing` → `Packaging` or `Dispatched`
  - `Packaging` → `Dispatched`
  - `Dispatched` → `Delivered`
  - `Delivered` → terminal (`[]`)
  - Backward, same-state, and `Processing`/`Packaging` → `Delivered` transitions are rejected (`409 invalid_transition`).
- **Tracking requirement:** `Dispatched` requires a non-empty trimmed `trackingNumber` (`422 tracking_number_required`). Tracking fields (`trackingProvider`, `trackingNumber`, `shipmentReference`) are stored on `order_fulfillment` separately from `shippingDetails.statusTracking` so operator-entered tracking never overwrites provider-truth evidence or `checkout_orders.payload_json`. `Delivered` preserves tracking and rejects clearing `trackingNumber`.
- **Snapshot immutability:** `checkout_orders.payload_json` is never updated by fulfillment reads, lazy initialization, transitions, or attention resolution.

---

## 2. Database Schema (`server/infrastructure/migrations/014_order_fulfillment.sql`)

- **`order_fulfillment`:** `order_id` (PK → `checkout_orders(id)`), `state`, `version` (`>= 1`), `tracking_provider`, `tracking_number`, `shipment_reference`, `updated_by`, `updated_at`, with a `CHECK` constraint requiring `tracking_number` for `Dispatched` and `Delivered`.
- **`order_fulfillment_events`:** append-only audit log (`id`, `order_id`, `event_type` in `'initialized' | 'transition' | 'attention_resolved'`, `from_state`, `to_state`, `version`, `actor_id`, `idempotency_key` `UNIQUE` for mutations and `NULL` for `'initialized'`, `request_fingerprint`, tracking columns, `note`, `attention_signal_at`, `created_at`), with `UNIQUE (order_id, version)` and a partial unique index ensuring at most one `'initialized'` event per order.

---

## 3. Eligibility and Lazy Initialization

- **Orders-owned eligibility (`orders.getFulfillmentEligibility`):** an order is fulfillable only when:
  1. It exists in `checkout_orders`,
  2. `checkout_request_id` does not satisfy `isSampleOrderRequestKey` (`demo-seed:*`),
  3. `paid_by_payment_id` is non-null,
  4. `payments.getPaymentPreparation` confirms the linked payment belongs to the order, has `status === 'PAID'`, and matches `grand_total_minor` and `currency`, and
  5. `payload.order.status` is not `On Hold`, `Canceled`, `Refunded`, or `Abandoned Checkout`, with `payload.order.paymentDetails.status === PaymentStatusEnum.Paid`.
- **Lazy creation:** `Processing` (`version = 1`) is created atomically on the first operator read (`GET`) or valid transition (`POST`) of an eligible order. Payment finalization (`finalizePaidCheckout`) is unchanged, and customer order reads (`GET /api/orders`, `GET /api/orders/:id`) never create fulfillment rows.
- **Ineligible orders:** `GET` returns `{ eligible: false, ineligibleReason, fulfillment: null, allowedNextStates: [], ... }` without writing a row; `POST` rejects with `409 order_not_fulfillable`.

---

## 4. Concurrency, Idempotency, and Transactions

- Mutations run inside `withCheckoutTransaction` (`ISOLATION LEVEL SERIALIZABLE`), locking `checkout_orders` (`FOR UPDATE`) and `order_fulfillment` (`FOR UPDATE`), and checking `order_fulfillment_events.idempotency_key` before writing.
- **Same key + same input:** returns `200` with `replayed: true` and the original committed `appliedEvent` outcome, even after subsequent transitions or process restarts.
- **Same key + different input (or different `orderId`):** returns `409 idempotency_conflict`.
- **Version compare-and-set:** `UPDATE order_fulfillment ... WHERE order_id = $orderId AND version = $expectedVersion`; stale or racing requests return `409 version_conflict` with `currentVersion` and `currentState`.
- **Composition for #886 and #888:** `fulfillment.transition` and `fulfillment.resolveAttention` detect active `AsyncLocalStorage` checkout transactions (`isInsideCheckoutTransaction()`), using a PostgreSQL `SAVEPOINT` for idempotency-race rollback so #888 outbox inserts and #886 shipment updates commit atomically in the caller's transaction.

---

## 5. Read-Time "Needs Attention" and Resolution

- **Read-time computation (`server/domain/fulfillment/read-model.ts`):** for orders in `Dispatched` or `Delivered`, `readFulfillmentProjections` inspects:
  - `checkout_refunds` (`refund_recorded`),
  - `checkout_stripe_refund_events` with `refund_id IS NULL` matched by `stripe_payment_intent_id` (`unrecognized_refund_event`), and
  - `payload.order.status IN ('On Hold', 'Canceled')` (`post_dispatch_order_hold_or_cancel`).
- No webhook path writes to `order_fulfillment`.
- **Resolution:** `POST` with `{ action: 'resolve_attention', expectedVersion, idempotencyKey, note? }` requires an active attention flag on a `Dispatched` or `Delivered` order, increments `version`, and appends an `'attention_resolved'` event storing `actor_id`, `created_at`, and `attention_signal_at` (the resolved signal watermark). Fulfillment state does not roll back and stock is not restored. Newer refund events arriving after the watermark re-activate `needsAttention`.

---

## 6. HTTP API and Read-Model Contract (#805, #886, #888)

- **Authorization:** both `GET /api/operator/orders/:id/fulfillment` and `POST /api/operator/orders/:id/fulfillment` enforce `await requireOperator(event, 'orders:fulfil')`. Anonymous callers, unsigned demo tokens, and non-operator or differently granted accounts receive `401`/`403`.
- **Client composables (`app/composables/api/operator.ts`):** `fetchOperatorOrderFulfillment`, `transitionOperatorOrderFulfillment`, `resolveOperatorOrderAttention`.
- **Read-model projection (`orders.list`, `orders.findById`):** when an `order_fulfillment` row exists, `order.status` projects `order_fulfillment.state` (preserving `On Hold` / `Canceled` if a pre-dispatch order was held or canceled after lazy initialization) and attaches `order.fulfillmentSummary`. Order lists, admin tabs, KPIs (`GET /api/dashboard/orders/admin/[type]`), admin order detail, and customer order views (`/order-summary/:id`, `/dashboard/client?tab=orders`) share this projection. Customer responses omit internal `needsAttention` diagnostics and operator `actorId` values.
