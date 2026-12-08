import { describe, expect, it } from 'vitest';
import { catalog } from '~~/server/domain/catalog';
import { getMockUserById } from '~~/server/utils/mockUsers';

describe('Catalog checkout quote', () => {
  it('returns every payable component from one server-authoritative EUR VAT-inclusive quote', async () => {
    const customer = getMockUserById('mock-customer-1');

    const result = await catalog.quoteCheckout({
      customer: customer || undefined,
      deliveryServiceId: 2,
      items: [{ productId: 'prod-1', quantity: 1 }],
    });

    expect(result).toEqual({
      kind: 'quoted',
      quote: expect.objectContaining({
        currency: 'EUR',
        pricesIncludeVat: true,
        lines: [
          expect.objectContaining({
            productId: 'prod-1',
            quantity: 1,
            vatRate: 0.21,
            listUnitPrice: { minor: 8_490, currency: 'EUR' },
            discountPercent: 5,
            discountTotal: { minor: 424, currency: 'EUR' },
            unitPrice: { minor: 8_066, currency: 'EUR' },
            lineTotal: { minor: 8_066, currency: 'EUR' },
            vatTotal: { minor: 1_400, currency: 'EUR' },
          }),
        ],
        merchandiseTotal: { minor: 8_066, currency: 'EUR' },
        merchandiseVatTotal: { minor: 1_400, currency: 'EUR' },
        discountTotal: { minor: 424, currency: 'EUR' },
        shippingTotal: { minor: 2_990, currency: 'EUR' },
        shippingVatTotal: { minor: 519, currency: 'EUR' },
        smallOrderCharge: { minor: 0, currency: 'EUR' },
        smallOrderTier: null,
        vatRate: 0.21,
        vatTotal: { minor: 1_919, currency: 'EUR' },
        grandTotal: { minor: 11_056, currency: 'EUR' },
        deliveryOption: expect.objectContaining({ service: expect.objectContaining({ id: 2 }) }),
      }),
    });
  });

  it('rejects unavailable delivery choices instead of accepting browser shipping money', async () => {
    const result = await catalog.quoteCheckout({
      deliveryServiceId: 'attacker-selected-service',
      items: [{ productId: 'prod-1', quantity: 1 }],
    });

    expect(result).toEqual({ kind: 'delivery-unavailable' });
  });

  it('extracts per-line VAT and shipping VAT separately into the aggregate VAT total', async () => {
    const result = await catalog.quoteCheckout({
      deliveryServiceId: 1,
      items: [
        { productId: 'prod-1', quantity: 1 },
        { productId: 'prod-2', quantity: 1 },
      ],
    });

    expect(result.kind).toBe('quoted');
    if (result.kind !== 'quoted') return;

    const summedLineVat = result.quote.lines.reduce((sum, line) => sum + line.vatTotal.minor, 0);
    expect(summedLineVat).toBe(result.quote.merchandiseVatTotal.minor);
    expect(result.quote.merchandiseVatTotal.minor + result.quote.shippingVatTotal.minor).toBe(result.quote.vatTotal.minor);
    expect(result.quote.grandTotal.minor).toBe(result.quote.merchandiseTotal.minor + result.quote.shippingTotal.minor);
  });
});
