export const fulfillmentStates = ['Processing', 'Packaging', 'Dispatched', 'Delivered'] as const;
export type FulfillmentState = (typeof fulfillmentStates)[number];

export const allowedFulfillmentTransitions: Record<FulfillmentState, readonly FulfillmentState[]> = {
  Processing: ['Packaging', 'Dispatched'],
  Packaging: ['Dispatched'],
  Dispatched: ['Delivered'],
  Delivered: [],
};

export type FulfillmentTracking = Readonly<{
  trackingProvider: string | null;
  trackingNumber: string | null;
  shipmentReference: string | null;
}>;

export type FulfillmentTrackingInput = {
  trackingProvider?: string | null;
  trackingNumber?: string | null;
  shipmentReference?: string | null;
};

export type FulfillmentAttentionReason = 'refund_recorded' | 'unrecognized_refund_event' | 'post_dispatch_order_hold_or_cancel';

export type FulfillmentIneligibleReason = 'sample-order' | 'unpaid' | 'on-hold' | 'canceled' | 'payment-not-paid' | 'invalid-order';

export type FulfillmentEventType = 'initialized' | 'transition' | 'attention_resolved';

export type OrderFulfillmentSnapshot = Readonly<{
  orderId: string;
  state: FulfillmentState;
  version: number;
  trackingProvider: string | null;
  trackingNumber: string | null;
  shipmentReference: string | null;
  updatedBy: string;
  updatedAt: string;
}>;

export type OrderFulfillmentEvent = Readonly<{
  id: string;
  orderId: string;
  eventType: FulfillmentEventType;
  fromState: FulfillmentState | null;
  toState: FulfillmentState;
  version: number;
  actorId: string;
  idempotencyKey: string | null;
  trackingProvider: string | null;
  trackingNumber: string | null;
  shipmentReference: string | null;
  note: string | null;
  createdAt: string;
}>;

export type FulfillmentAttentionState = Readonly<{
  needsAttention: boolean;
  reasons: readonly FulfillmentAttentionReason[];
  latestSignalAt: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
}>;

export type OperatorFulfillmentView = Readonly<{
  orderId: string;
  eligible: boolean;
  ineligibleReason: FulfillmentIneligibleReason | null;
  fulfillment: OrderFulfillmentSnapshot | null;
  allowedNextStates: readonly FulfillmentState[];
  attention: FulfillmentAttentionState;
  events: readonly OrderFulfillmentEvent[];
}>;

export type OperatorFulfillmentMutationResult = OperatorFulfillmentView &
  Readonly<{
    replayed: boolean;
    appliedEvent: OrderFulfillmentEvent;
  }>;

export type OperatorFulfillmentResponse = {
  status: 'success';
  data: OperatorFulfillmentView;
};

export type OperatorFulfillmentMutationResponse = {
  status: 'success';
  data: OperatorFulfillmentMutationResult;
};

export type TransitionFulfillmentRequest = {
  action?: 'transition';
  to: FulfillmentState;
  expectedVersion: number;
  idempotencyKey: string;
  tracking?: FulfillmentTrackingInput;
};

export type ResolveFulfillmentAttentionRequest = {
  action: 'resolve_attention';
  expectedVersion: number;
  idempotencyKey: string;
  note?: string | null;
};

export type OperatorFulfillmentCommandRequest = TransitionFulfillmentRequest | ResolveFulfillmentAttentionRequest;

/**
 * Order-level read-model projection attached to OrderInterface on read.
 * Customer reads expose state and tracking fields without operator actor IDs or internal attention diagnostics.
 */
export type OrderFulfillmentSummary = Readonly<{
  state: FulfillmentState;
  version: number;
  trackingProvider: string | null;
  trackingNumber: string | null;
  shipmentReference: string | null;
  updatedAt: string;
  needsAttention?: boolean;
  attentionReasons?: readonly FulfillmentAttentionReason[];
}>;
