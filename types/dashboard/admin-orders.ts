import type { OrderInterface } from '~~/types/order-summary/item';
import type { WidgetTypeEnum } from '~~/types/dashboard/orders';
import type { Currency } from '~~/types/order/currency';

export type WidgetApiType = `${WidgetTypeEnum}`;

export interface WidgetResponse {
  status: string;
  data: {
    total: string | number;
    currency?: Currency;
    byCurrency?: Partial<Record<Currency, number>>;
  };
}

export interface PaginatedOrdersResponse {
  status: string;
  data: {
    total_items: number;
    page_count: number;
    page?: number;
    items: OrderInterface[];
  };
}
