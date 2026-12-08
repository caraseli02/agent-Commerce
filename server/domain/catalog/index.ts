import { resolveAppliedDiscountPercent, resolveCustomerUnitPrice, resolveTierUnitPrice } from '~~/helpers/cart-pricing';
import { mockProducts } from '~~/server/utils/mockProducts';
import type { UserInterface } from '~~/types/auth/user-interface';
import type { ShippingOrderPricingOption } from '~~/types/order-summary/shipping-services';
import { resolveSmallOrderCharge, type SmallOrderChargeTier } from '~~/helpers/order-money';
import { STOREFRONT_CURRENCY, type Currency } from '~~/types/order/currency';
import { SPANISH_STANDARD_VAT_RATE, catalogCategoryVatRates, extractInclusiveVatMinor, resolveCategoryVatRate } from './tax';

export { SPANISH_STANDARD_VAT_RATE, catalogCategoryVatRates, extractInclusiveVatMinor, resolveCategoryVatRate };
export const catalogCurrency: Currency = STOREFRONT_CURRENCY;

export type CatalogMoney = Readonly<{
  minor: number;
  currency: Currency;
}>;

export type CatalogQuoteLine = Readonly<{
  productId: string;
  sku: string;
  name: string;
  quantity: number;
  vatRate: number;
  listUnitPrice: CatalogMoney;
  discountPercent: number;
  discountTotal: CatalogMoney;
  unitPrice: CatalogMoney;
  lineTotal: CatalogMoney;
}>;

export type CatalogQuote = Readonly<{
  currency: Currency;
  pricesIncludeVat: boolean;
  quotedAt: Date;
  lines: readonly CatalogQuoteLine[];
  merchandiseTotal: CatalogMoney;
  discountTotal: CatalogMoney;
  smallOrderCharge: CatalogMoney;
  smallOrderTier: SmallOrderChargeTier | null;
}>;

export type QuoteItemsResult =
  { kind: 'quoted'; quote: CatalogQuote } | { kind: 'unavailable'; productId: string } | { kind: 'tax-unavailable'; productId: string };

export type CatalogCheckoutQuote = Omit<CatalogQuote, 'lines'> &
  Readonly<{
    lines: readonly (CatalogQuoteLine & { vatTotal: CatalogMoney })[];
    deliveryOption: ShippingOrderPricingOption;
    shippingTotal: CatalogMoney;
    shippingVatTotal: CatalogMoney;
    merchandiseVatTotal: CatalogMoney;
    vatRate: number;
    vatTotal: CatalogMoney;
    grandTotal: CatalogMoney;
  }>;

export type QuoteCheckoutResult =
  | { kind: 'quoted'; quote: CatalogCheckoutQuote }
  | { kind: 'unavailable'; productId: string }
  | { kind: 'tax-unavailable'; productId: string }
  | { kind: 'delivery-unavailable' };

const deliveryOptions: readonly ShippingOrderPricingOption[] = [
  { service: { id: 1, courierName: 'Demo Express', name: 'Standard Delivery' }, price: { total: 19.9, noVat: 16.45 } },
  { service: { id: 2, courierName: 'Fast Lane', name: 'Next Day' }, price: { total: 29.9, noVat: 24.71 } },
];

// Owner decision D3 (2026-11-03): no small-order charge in EUR; historic RON snapshots keep theirs.
const smallOrderTiers: readonly SmallOrderChargeTier[] = [];

const quoteItems = async (input: {
  customer?: UserInterface;
  items: readonly { productId: string; quantity: number }[];
}): Promise<QuoteItemsResult> => {
  const currency = catalogCurrency;
  const lines: CatalogQuoteLine[] = [];

  for (const requested of input.items) {
    const product = mockProducts.find((candidate) => candidate._id === requested.productId || candidate.code === requested.productId);

    if (!product?.active) {
      return { kind: 'unavailable', productId: requested.productId };
    }

    const vatRate = resolveCategoryVatRate(product.category);
    if (vatRate === null) {
      return { kind: 'tax-unavailable', productId: product._id };
    }

    const quantity = Math.max(0, Number(requested.quantity || 0));
    const customerDiscount = Number(input.customer?.adminSettings?.discount?.value || 0);
    const listUnitPriceMinor = Math.round(resolveTierUnitPrice(product, quantity) * 100);
    const discountPercent = resolveAppliedDiscountPercent(product, customerDiscount);
    const unitPriceMinor = Math.round(resolveCustomerUnitPrice(product, customerDiscount, quantity) * 100);
    const discountTotalMinor = (listUnitPriceMinor - unitPriceMinor) * quantity;

    lines.push({
      productId: product._id,
      sku: product.code,
      name: product.name,
      quantity,
      vatRate,
      listUnitPrice: { minor: listUnitPriceMinor, currency },
      discountPercent,
      discountTotal: { minor: discountTotalMinor, currency },
      unitPrice: {
        minor: unitPriceMinor,
        currency,
      },
      lineTotal: {
        minor: unitPriceMinor * quantity,
        currency,
      },
    });
  }

  const totalMinor = lines.reduce((sum, line) => sum + line.lineTotal.minor, 0);
  const discountTotalMinor = lines.reduce((sum, line) => sum + line.discountTotal.minor, 0);
  const smallOrder = resolveSmallOrderCharge(totalMinor / 100, [...smallOrderTiers]);

  return {
    kind: 'quoted',
    quote: {
      currency,
      pricesIncludeVat: true,
      quotedAt: new Date(),
      lines,
      merchandiseTotal: {
        minor: totalMinor,
        currency,
      },
      discountTotal: {
        minor: discountTotalMinor,
        currency,
      },
      smallOrderCharge: {
        minor: Math.round(smallOrder.charge * 100),
        currency,
      },
      smallOrderTier: smallOrder.tier,
    },
  };
};

const quoteDelivery = async (serviceId?: string | number | null) => {
  const normalizedId = Number(serviceId || 1);
  const option = deliveryOptions.find((candidate) => candidate.service.id === normalizedId);
  return option ? { kind: 'quoted' as const, option } : { kind: 'unavailable' as const };
};

const quoteCheckout = async (input: {
  customer?: UserInterface;
  items: readonly { productId: string; quantity: number }[];
  deliveryServiceId?: string | number | null;
}): Promise<QuoteCheckoutResult> => {
  const merchandise = await quoteItems(input);
  if (merchandise.kind !== 'quoted') return merchandise;

  const delivery = await quoteDelivery(input.deliveryServiceId);
  if (delivery.kind === 'unavailable') return { kind: 'delivery-unavailable' };

  const currency = merchandise.quote.currency;
  const shippingMinor = Math.round(delivery.option.price.total * 100);
  const lines = merchandise.quote.lines.map((line) => ({
    ...line,
    vatTotal: {
      minor: extractInclusiveVatMinor(line.lineTotal.minor, line.vatRate),
      currency,
    },
  }));
  const merchandiseVatMinor = lines.reduce((sum, line) => sum + line.vatTotal.minor, 0);
  const shippingVatMinor = extractInclusiveVatMinor(shippingMinor, SPANISH_STANDARD_VAT_RATE);
  const vatMinor = merchandiseVatMinor + shippingVatMinor;
  const distinctRates = new Set(lines.map((line) => line.vatRate));
  const vatRate = distinctRates.size === 1 ? (lines[0]?.vatRate ?? SPANISH_STANDARD_VAT_RATE) : SPANISH_STANDARD_VAT_RATE;
  // Prices are VAT-inclusive: grand total is merchandise + smallOrderCharge + shipping without adding VAT on top.
  const grandTotalMinor = merchandise.quote.merchandiseTotal.minor + merchandise.quote.smallOrderCharge.minor + shippingMinor;

  return {
    kind: 'quoted',
    quote: {
      ...merchandise.quote,
      lines,
      deliveryOption: delivery.option,
      shippingTotal: { minor: shippingMinor, currency },
      shippingVatTotal: { minor: shippingVatMinor, currency },
      merchandiseVatTotal: { minor: merchandiseVatMinor, currency },
      vatRate,
      vatTotal: { minor: vatMinor, currency },
      grandTotal: { minor: grandTotalMinor, currency },
    },
  };
};

export const catalog = {
  quoteItems,
  quoteDelivery,
  quoteCheckout,
  deliveryOptions,
  smallOrderTiers,
};
