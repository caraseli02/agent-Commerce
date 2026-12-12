import {
  allowedFulfillmentTransitions,
  fulfillmentStates,
  type FulfillmentAttentionReason,
  type FulfillmentAttentionState,
  type FulfillmentEventType,
  type FulfillmentIneligibleReason,
  type FulfillmentState,
  type FulfillmentTracking,
  type FulfillmentTrackingInput,
  type OperatorFulfillmentCommandRequest,
  type OperatorFulfillmentMutationResult,
  type OperatorFulfillmentView,
  type OrderFulfillmentEvent,
  type OrderFulfillmentSnapshot,
  type OrderFulfillmentSummary,
} from '~~/types/fulfillment';

export { allowedFulfillmentTransitions, fulfillmentStates };
export type {
  FulfillmentAttentionReason,
  FulfillmentAttentionState,
  FulfillmentEventType,
  FulfillmentIneligibleReason,
  FulfillmentState,
  FulfillmentTracking,
  FulfillmentTrackingInput,
  OperatorFulfillmentCommandRequest,
  OperatorFulfillmentMutationResult,
  OperatorFulfillmentView,
  OrderFulfillmentEvent,
  OrderFulfillmentSnapshot,
  OrderFulfillmentSummary,
};

export const parseFulfillmentState = (value: unknown): FulfillmentState | null =>
  typeof value === 'string' && fulfillmentStates.some((state) => state === value) ? (value as FulfillmentState) : null;
