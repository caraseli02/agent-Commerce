import { useNuxtApp } from '#app';
import type {
  OperatorInventoryResponse,
  OperatorMeResponse,
  OperatorStockAdjustmentRequest,
  OperatorStockAdjustmentResponse,
} from '~~/types/inventory';

const ME_RESOURCE = '/operator/me';
const INVENTORY_RESOURCE = '/operator/inventory';
const INVENTORY_ADJUSTMENTS_RESOURCE = '/operator/inventory/adjustments';

export async function fetchOperatorMe() {
  const { $apiClient } = useNuxtApp();

  return await $apiClient<OperatorMeResponse>(ME_RESOURCE, {
    method: 'GET',
    cache: 'no-store',
  });
}

export async function fetchOperatorInventory() {
  const { $apiClient } = useNuxtApp();

  return await $apiClient<OperatorInventoryResponse>(INVENTORY_RESOURCE, {
    method: 'GET',
    cache: 'no-store',
  });
}

export async function submitOperatorStockAdjustment(payload: OperatorStockAdjustmentRequest) {
  const { $apiClient } = useNuxtApp();

  return await $apiClient<OperatorStockAdjustmentResponse>(INVENTORY_ADJUSTMENTS_RESOURCE, {
    method: 'POST',
    body: payload,
    cache: 'no-store',
  });
}
