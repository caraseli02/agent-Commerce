import { describe, expect, it, vi } from 'vitest';
import type { $Fetch } from 'ofetch';
import {
  fetchOperatorOrderFulfillment,
  resolveOperatorOrderAttention,
  transitionOperatorOrderFulfillment,
} from '~/composables/api/operator';

describe('operator fulfillment API composables', () => {
  it('fetchOperatorOrderFulfillment reads the operator fulfillment endpoint with no-store caching', async () => {
    const apiClient = vi.fn(async (url: string, options: Record<string, unknown>) => ({
      status: 'success',
      data: { url, options },
    })) as unknown as $Fetch;

    const response = await fetchOperatorOrderFulfillment('ord-123', apiClient);

    expect(apiClient).toHaveBeenCalledWith('/operator/orders/ord-123/fulfillment', {
      method: 'GET',
      cache: 'no-store',
    });
    expect(response).toMatchObject({ status: 'success' });
  });

  it('transitionOperatorOrderFulfillment posts a transition command for the encoded order ID', async () => {
    const apiClient = vi.fn(async (url: string, options: Record<string, unknown>) => ({
      status: 'success',
      data: { url, options },
    })) as unknown as $Fetch;

    await transitionOperatorOrderFulfillment(
      'ord/123',
      {
        to: 'Dispatched',
        expectedVersion: 2,
        idempotencyKey: 'fulfil-key-1',
        tracking: {
          trackingProvider: 'Correos Express',
          trackingNumber: 'TRK-001',
          shipmentReference: 'REF-001',
        },
      },
      apiClient,
    );

    expect(apiClient).toHaveBeenCalledWith('/operator/orders/ord%2F123/fulfillment', {
      method: 'POST',
      body: {
        action: 'transition',
        to: 'Dispatched',
        expectedVersion: 2,
        idempotencyKey: 'fulfil-key-1',
        tracking: {
          trackingProvider: 'Correos Express',
          trackingNumber: 'TRK-001',
          shipmentReference: 'REF-001',
        },
      },
    });
  });

  it('resolveOperatorOrderAttention posts a resolve_attention command', async () => {
    const apiClient = vi.fn(async (url: string, options: Record<string, unknown>) => ({
      status: 'success',
      data: { url, options },
    })) as unknown as $Fetch;

    await resolveOperatorOrderAttention(
      'ord-999',
      {
        expectedVersion: 3,
        idempotencyKey: 'resolve-key-1',
        note: 'Verified post-dispatch refund manually.',
      },
      apiClient,
    );

    expect(apiClient).toHaveBeenCalledWith('/operator/orders/ord-999/fulfillment', {
      method: 'POST',
      body: {
        action: 'resolve_attention',
        expectedVersion: 3,
        idempotencyKey: 'resolve-key-1',
        note: 'Verified post-dispatch refund manually.',
      },
    });
  });
});
