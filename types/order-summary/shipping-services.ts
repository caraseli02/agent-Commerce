import type { Currency } from '~~/types/order/currency';

interface Price {
  total: number;
  noVat: number;
}

export interface ShippingOrderPricingService {
  id: number;
  courierName?: string;
  name?: string;
}

export interface ShippingOrderPricingOption {
  price: Price;
  service: ShippingOrderPricingService;
}

export interface ShippingOrderPricingResponse {
  selected: ShippingOrderPricingOption;
  list: ShippingOrderPricingOption[];
  /** Server-issued identity for the cart revision and payable quote the buyer reviewed. */
  review?: {
    cartRevision: string;
    quoteFingerprint: string;
  };
  quote?: {
    currency: Currency;
    pricesIncludeVat?: boolean;
    merchandiseTotal: number;
    discountTotal: number;
    shippingTotal: number;
    shippingVatTotal?: number;
    merchandiseVatTotal?: number;
    smallOrderCharge: number;
    vatRate: number;
    vatTotal: number;
    grandTotal: number;
    smallOrderTier: {
      _id?: string;
      min: number;
      max: number;
      price: number;
    } | null;
    lines: Array<{
      productId: string;
      quantity: number;
      vatRate?: number;
      listUnitPrice: number;
      discountPercent: number;
      discountTotal: number;
      unitPrice: number;
      lineTotal: number;
      vatTotal: number;
    }>;
  };
}
