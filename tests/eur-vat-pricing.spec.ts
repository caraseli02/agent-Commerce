import { describe, expect, it } from 'vitest';
import {
  SPANISH_STANDARD_VAT_RATE,
  catalogCategoryVatRates,
  divideRoundHalfUp,
  extractInclusiveVatMinor,
  resolveCategoryVatRate,
} from '~~/server/domain/catalog/tax';
import { catalog } from '~~/server/domain/catalog';
import { resolveTierUnitPrice } from '~~/helpers/cart-pricing';
import { mockProducts } from '~~/server/utils/mockProducts';

describe('Spanish EUR VAT-inclusive policy and rounding boundaries', () => {
  it('explicitly configures 21% IVA for every demo product category and fails closed on unknown categories', () => {
    expect(mockProducts).toHaveLength(24);
    for (const product of mockProducts) {
      expect(catalogCategoryVatRates[product.category]).toBe(SPANISH_STANDARD_VAT_RATE);
      expect(resolveCategoryVatRate(product.category)).toBe(0.21);
    }

    expect(resolveCategoryVatRate('UnknownCategory')).toBeNull();
    expect(resolveCategoryVatRate('')).toBeNull();
    expect(resolveCategoryVatRate(undefined)).toBeNull();
  });

  it('fails closed with tax-unavailable when a product has an unconfigured category', async () => {
    const originalCategory = mockProducts[0]!.category;
    mockProducts[0]!.category = 'UnconfiguredGoods';
    try {
      expect(await catalog.quoteItems({ items: [{ productId: mockProducts[0]!._id, quantity: 1 }] })).toEqual({
        kind: 'tax-unavailable',
        productId: mockProducts[0]!._id,
      });
      expect(
        await catalog.quoteCheckout({
          items: [{ productId: mockProducts[0]!._id, quantity: 1 }],
          deliveryServiceId: 1,
        }),
      ).toEqual({
        kind: 'tax-unavailable',
        productId: mockProducts[0]!._id,
      });
    } finally {
      mockProducts[0]!.category = originalCategory;
    }
  });

  it('rounds half up in integer minor units without floating-point drift', () => {
    expect(divideRoundHalfUp(4, 2)).toBe(2);
    expect(divideRoundHalfUp(5, 2)).toBe(3);
    expect(divideRoundHalfUp(241, 10)).toBe(24);
    expect(divideRoundHalfUp(245, 10)).toBe(25);

    expect(extractInclusiveVatMinor(0, 0.21)).toBe(0);
    // €1.21 gross at 21% -> €1.00 net + €0.21 VAT
    expect(extractInclusiveVatMinor(121, 0.21)).toBe(21);
    // €1.00 gross at 21%: 100 / 1.21 = 82.6446 -> 83 net -> 17 VAT
    expect(extractInclusiveVatMinor(100, 0.21)).toBe(17);
    // Just below half: 49 * 10000 / 12100 = 40.4958... -> 40 net -> 9 VAT
    expect(extractInclusiveVatMinor(49, 0.21)).toBe(9);
    // Just above half: 72 * 10000 / 12100 = 59.5041... -> 60 net -> 12 VAT
    expect(extractInclusiveVatMinor(72, 0.21)).toBe(12);
    // Exact half-up boundary: 3 / 1.20 = 2.5 -> 3 net -> 0 VAT
    expect(extractInclusiveVatMinor(3, 0.2)).toBe(0);
  });

  it('keeps EUR numeric sample prices, drops small-order charge (D3), and never adds VAT on top of inclusive prices', async () => {
    const lowValueProduct = mockProducts.find((p) => p.active && resolveTierUnitPrice(p, 1) < 50);
    expect(lowValueProduct).toBeDefined();

    const lowValue = await catalog.quoteCheckout({
      deliveryServiceId: 1,
      items: [{ productId: lowValueProduct!._id, quantity: 1 }],
    });

    expect(lowValue.kind).toBe('quoted');
    if (lowValue.kind !== 'quoted') return;

    expect(lowValue.quote.currency).toBe('EUR');
    expect(lowValue.quote.pricesIncludeVat).toBe(true);
    expect(lowValue.quote.smallOrderCharge).toEqual({ minor: 0, currency: 'EUR' });
    expect(lowValue.quote.smallOrderTier).toBeNull();
    expect(lowValue.quote.merchandiseTotal.minor).toBeLessThan(5_000);
    expect(lowValue.quote.grandTotal.minor).toBe(lowValue.quote.merchandiseTotal.minor + lowValue.quote.shippingTotal.minor);
    expect(lowValue.quote.vatTotal.minor).toBe(lowValue.quote.merchandiseVatTotal.minor + lowValue.quote.shippingVatTotal.minor);
  });

  it('quotes all 24 SKUs in EUR with integer-cent VAT breakdown', async () => {
    for (const product of mockProducts) {
      const result = await catalog.quoteCheckout({
        deliveryServiceId: 1,
        items: [{ productId: product._id, quantity: 1 }],
      });
      expect(result.kind).toBe('quoted');
      if (result.kind !== 'quoted') continue;
      expect(result.quote.currency).toBe('EUR');
      expect(result.quote.vatRate).toBe(0.21);
      expect(result.quote.lines[0]?.vatRate).toBe(0.21);
      expect(result.quote.grandTotal.minor).toBe(result.quote.merchandiseTotal.minor + result.quote.shippingTotal.minor);
    }
  });
});
