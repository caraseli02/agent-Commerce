import { useNuxtApp } from '#app';
import type { $Fetch } from 'ofetch';
import type {
  OperatorFulfillmentMutationResponse,
  OperatorFulfillmentResponse,
  ResolveFulfillmentAttentionRequest,
  TransitionFulfillmentRequest,
} from '~~/types/fulfillment';
import type {
  OperatorInventoryResponse,
  OperatorMeResponse,
  OperatorStockAdjustmentRequest,
  OperatorStockAdjustmentResponse,
} from '~~/types/inventory';

const ME_RESOURCE = '/operator/me';
const INVENTORY_RESOURCE = '/operator/inventory';
const INVENTORY_ADJUSTMENTS_RESOURCE = '/operator/inventory/adjustments';
const operatorOrderFulfillmentResource = (orderId: string) => `/operator/orders/${encodeURIComponent(orderId)}/fulfillment`;

function getApiClient(apiClient?: $Fetch) {
  return apiClient ?? useNuxtApp().$apiClient;
}

export async function fetchOperatorMe() {
  const $apiClient = getApiClient();

  return await $apiClient<OperatorMeResponse>(ME_RESOURCE, {
    method: 'GET',
    cache: 'no-store',
  });
}

export async function fetchOperatorInventory() {
  const $apiClient = getApiClient();

  return await $apiClient<OperatorInventoryResponse>(INVENTORY_RESOURCE, {
    method: 'GET',
    cache: 'no-store',
  });
}

export async function submitOperatorStockAdjustment(payload: OperatorStockAdjustmentRequest, apiClient?: $Fetch) {
  const $apiClient = getApiClient(apiClient);

  return await $apiClient<OperatorStockAdjustmentResponse>(INVENTORY_ADJUSTMENTS_RESOURCE, {
    method: 'POST',
    body: payload,
    cache: 'no-store',
  });
}

export async function fetchOperatorOrderFulfillment(orderId: string, apiClient?: $Fetch) {
  const $apiClient = getApiClient(apiClient);

  return await $apiClient<OperatorFulfillmentResponse>(operatorOrderFulfillmentResource(orderId), {
    method: 'GET',
    cache: 'no-store',
  });
}

export async function transitionOperatorOrderFulfillment(orderId: string, payload: TransitionFulfillmentRequest, apiClient?: $Fetch) {
  const $apiClient = getApiClient(apiClient);

  return await $apiClient<OperatorFulfillmentMutationResponse>(operatorOrderFulfillmentResource(orderId), {
    method: 'POST',
    body: {
      action: 'transition',
      ...payload,
    },
  });
}

export async function resolveOperatorOrderAttention(
  orderId: string,
  payload: Omit<ResolveFulfillmentAttentionRequest, 'action'>,
  apiClient?: $Fetch,
) {
  const $apiClient = getApiClient(apiClient);

  return await $apiClient<OperatorFulfillmentMutationResponse>(operatorOrderFulfillmentResource(orderId), {
    method: 'POST',
    body: {
      action: 'resolve_attention',
      ...payload,
    },
  });
}
