import { getCheckoutDatabase } from '~~/server/infrastructure/checkout-database';
import { OrderStatus } from '~~/types/order-summary/item';
import {
  parseFulfillmentState,
  type FulfillmentAttentionReason,
  type FulfillmentAttentionState,
  type FulfillmentState,
  type OrderFulfillmentSummary,
} from './contracts';

type ProjectionRow = {
  order_id: string;
  state: unknown;
  version: number;
  tracking_provider: string | null;
  tracking_number: string | null;
  shipment_reference: string | null;
  updated_by: string;
  updated_at: unknown;
  payload_json: string;
  order_updated_at: unknown;
  refund_signal_at: unknown;
  recognized_refund_event_at: unknown;
  unrecognized_refund_event_at: unknown;
  resolved_by: string | null;
  resolved_at: unknown;
  resolved_signal_at: unknown;
};

export type ProjectedOrderFulfillment = Readonly<{
  orderId: string;
  state: FulfillmentState;
  version: number;
  trackingProvider: string | null;
  trackingNumber: string | null;
  shipmentReference: string | null;
  updatedBy: string;
  updatedAt: string;
  payloadStatus: OrderStatus | null;
  attention: FulfillmentAttentionState;
}>;

export const emptyFulfillmentAttention: FulfillmentAttentionState = {
  needsAttention: false,
  reasons: [],
  latestSignalAt: null,
  resolvedAt: null,
  resolvedBy: null,
};

export const toIsoTimestamp = (value: unknown): string | null => {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
};

const toTimestampMs = (value: unknown): number | null => {
  const iso = toIsoTimestamp(value);
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : null;
};

const parsePayloadStatus = (payloadJson: string): { status: OrderStatus | null; updatedAt: unknown } => {
  try {
    const parsed = JSON.parse(payloadJson) as { order?: { status?: unknown; updatedAt?: unknown } };
    const status = typeof parsed?.order?.status === 'string' ? (parsed.order.status as OrderStatus) : null;
    return { status, updatedAt: parsed?.order?.updatedAt ?? null };
  } catch {
    return { status: null, updatedAt: null };
  }
};

export const computeAttentionFromSignals = (input: {
  state: FulfillmentState;
  payloadStatus: OrderStatus | null;
  payloadUpdatedAt: unknown;
  orderUpdatedAt: unknown;
  refundSignalAt: unknown;
  recognizedRefundEventAt: unknown;
  unrecognizedRefundEventAt: unknown;
  resolvedAt: unknown;
  resolvedBy: string | null;
  resolvedSignalAt: unknown;
}): FulfillmentAttentionState => {
  const resolvedAtIso = toIsoTimestamp(input.resolvedAt);
  const resolvedAtMs = toTimestampMs(input.resolvedAt);
  const resolvedSignalAtMs = toTimestampMs(input.resolvedSignalAt);

  if (input.state !== 'Dispatched' && input.state !== 'Delivered') {
    return {
      needsAttention: false,
      reasons: [],
      latestSignalAt: null,
      resolvedAt: resolvedAtIso,
      resolvedBy: input.resolvedBy,
    };
  }

  const reasons: FulfillmentAttentionReason[] = [];
  const signalTimes: number[] = [];

  const refundMs = toTimestampMs(input.refundSignalAt);
  const recognizedEventMs = toTimestampMs(input.recognizedRefundEventAt);
  if (refundMs !== null || recognizedEventMs !== null) {
    reasons.push('refund_recorded');
    if (refundMs !== null) signalTimes.push(refundMs);
    if (recognizedEventMs !== null) signalTimes.push(recognizedEventMs);
  }

  const unrecognizedMs = toTimestampMs(input.unrecognizedRefundEventAt);
  if (unrecognizedMs !== null) {
    reasons.push('unrecognized_refund_event');
    signalTimes.push(unrecognizedMs);
  }

  if (input.payloadStatus === OrderStatus.OnHold || input.payloadStatus === OrderStatus.Canceled) {
    reasons.push('post_dispatch_order_hold_or_cancel');
    const holdOrCancelMs = toTimestampMs(input.payloadUpdatedAt) ?? toTimestampMs(input.orderUpdatedAt);
    if (holdOrCancelMs !== null) signalTimes.push(holdOrCancelMs);
  }

  const latestSignalMs = signalTimes.length ? Math.max(...signalTimes) : null;
  const latestSignalAt = latestSignalMs !== null ? new Date(latestSignalMs).toISOString() : null;

  const resolvedWatermarkMs = resolvedAtMs !== null ? Math.max(resolvedAtMs, resolvedSignalAtMs ?? resolvedAtMs) : null;
  const needsAttention =
    reasons.length > 0 && latestSignalMs !== null && (resolvedWatermarkMs === null || latestSignalMs > resolvedWatermarkMs);

  return {
    needsAttention,
    reasons,
    latestSignalAt,
    resolvedAt: resolvedAtIso,
    resolvedBy: input.resolvedBy,
  };
};

const projectionSql = (includeAttention: boolean) => `
  SELECT
    f.order_id,
    f.state,
    f.version,
    f.tracking_provider,
    f.tracking_number,
    f.shipment_reference,
    f.updated_by,
    f.updated_at,
    o.payload_json,
    o.updated_at AS order_updated_at
    ${
      includeAttention
        ? `,
    (
      SELECT MAX(GREATEST(r.created_at, r.updated_at))
        FROM checkout_payments p
        JOIN checkout_refunds r ON r.payment_id = p.id
       WHERE p.order_id = f.order_id
    ) AS refund_signal_at,
    (
      SELECT MAX(e.observed_at)
        FROM checkout_payments p
        JOIN checkout_refunds r ON r.payment_id = p.id
        JOIN checkout_stripe_refund_events e ON e.refund_id = r.id
       WHERE p.order_id = f.order_id
    ) AS recognized_refund_event_at,
    (
      SELECT MAX(e.observed_at)
        FROM checkout_payments p
        JOIN checkout_stripe_refund_events e ON e.stripe_payment_intent_id = p.stripe_payment_intent_id
       WHERE p.order_id = f.order_id
         AND e.refund_id IS NULL
         AND p.stripe_payment_intent_id IS NOT NULL
    ) AS unrecognized_refund_event_at,
    res.actor_id AS resolved_by,
    res.created_at AS resolved_at,
    res.attention_signal_at AS resolved_signal_at`
        : `,
    NULL AS refund_signal_at,
    NULL AS recognized_refund_event_at,
    NULL AS unrecognized_refund_event_at,
    NULL AS resolved_by,
    NULL AS resolved_at,
    NULL AS resolved_signal_at`
    }
  FROM order_fulfillment f
  JOIN checkout_orders o ON o.id = f.order_id
  ${
    includeAttention
      ? `LEFT JOIN LATERAL (
    SELECT ev.actor_id, ev.created_at, ev.attention_signal_at
      FROM order_fulfillment_events ev
     WHERE ev.order_id = f.order_id
       AND ev.event_type = 'attention_resolved'
     ORDER BY ev.version DESC
     LIMIT 1
  ) res ON TRUE`
      : ''
  }
  WHERE f.order_id IN (SELECT jsonb_array_elements_text($1::jsonb))
`;

export const readFulfillmentProjections = async (
  orderIds: readonly string[],
  options: { includeAttention?: boolean } = {},
): Promise<Map<string, ProjectedOrderFulfillment>> => {
  const uniqueIds = [...new Set(orderIds.filter(Boolean))];
  const map = new Map<string, ProjectedOrderFulfillment>();
  if (!uniqueIds.length) return map;

  const includeAttention = options.includeAttention ?? false;
  const database = await getCheckoutDatabase();
  const rows = await database.query<ProjectionRow>(projectionSql(includeAttention), [JSON.stringify(uniqueIds)]);

  for (const row of rows) {
    const state = parseFulfillmentState(row.state);
    if (!state) continue;

    const { status: payloadStatus, updatedAt: payloadUpdatedAt } = parsePayloadStatus(row.payload_json);
    const updatedAt = toIsoTimestamp(row.updated_at) ?? new Date(0).toISOString();
    const attention = includeAttention
      ? computeAttentionFromSignals({
          state,
          payloadStatus,
          payloadUpdatedAt,
          orderUpdatedAt: row.order_updated_at,
          refundSignalAt: row.refund_signal_at,
          recognizedRefundEventAt: row.recognized_refund_event_at,
          unrecognizedRefundEventAt: row.unrecognized_refund_event_at,
          resolvedAt: row.resolved_at,
          resolvedBy: row.resolved_by,
          resolvedSignalAt: row.resolved_signal_at,
        })
      : emptyFulfillmentAttention;

    map.set(row.order_id, {
      orderId: row.order_id,
      state,
      version: Number(row.version),
      trackingProvider: row.tracking_provider,
      trackingNumber: row.tracking_number,
      shipmentReference: row.shipment_reference,
      updatedBy: row.updated_by,
      updatedAt,
      payloadStatus,
      attention,
    });
  }

  return map;
};

export const readSingleOrderAttention = async (orderId: string): Promise<FulfillmentAttentionState> => {
  const projections = await readFulfillmentProjections([orderId], { includeAttention: true });
  return projections.get(orderId)?.attention ?? emptyFulfillmentAttention;
};

export const resolveProjectedOrderStatus = (payloadStatus: OrderStatus, projection?: ProjectedOrderFulfillment): OrderStatus => {
  if (!projection) return payloadStatus;
  if (projection.state === 'Dispatched' || projection.state === 'Delivered') {
    return projection.state as OrderStatus;
  }
  if (payloadStatus === OrderStatus.OnHold || payloadStatus === OrderStatus.Canceled) {
    return payloadStatus;
  }
  return projection.state as OrderStatus;
};

export const toOrderFulfillmentSummary = (
  projection: ProjectedOrderFulfillment,
  options: { includeOperatorMetadata?: boolean } = {},
): OrderFulfillmentSummary => ({
  state: projection.state,
  version: projection.version,
  trackingProvider: projection.trackingProvider,
  trackingNumber: projection.trackingNumber,
  shipmentReference: projection.shipmentReference,
  updatedAt: projection.updatedAt,
  ...(options.includeOperatorMetadata
    ? {
        needsAttention: projection.attention.needsAttention,
        attentionReasons: projection.attention.reasons,
      }
    : {}),
});
