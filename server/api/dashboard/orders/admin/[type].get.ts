import { orders } from '~~/server/domain/orders';
import { getOrderWidgetTotal } from '~~/server/utils/mockDashboardDemo';
import { requireRequester } from '~~/server/utils/requireRequester';
import { parseNormalizedCurrency, STOREFRONT_CURRENCY, supportedCurrencies, type Currency } from '~~/types/order/currency';

type PersistedOrder = Awaited<ReturnType<typeof orders.list>>[number];

const orderTotal = (order: PersistedOrder) => Number(order.money?.total ?? order.total ?? 0);
const unitsInOrder = (order: PersistedOrder) => (order.products || []).reduce((sum, item) => sum + Number(item.stock || 0), 0);
const resolveOrderCurrency = (order: PersistedOrder): Currency =>
  parseNormalizedCurrency(order.money?.currency ?? (order as { currency?: unknown }).currency) ?? 'RON';

const roundTwo = (value: number) => Math.round(value * 100) / 100;

// The Overview KPIs read the same persisted orders as the order list and tabs,
// grouped by currency so RON history and EUR orders are never summed together.
const monetaryMetricValues: Record<string, (list: PersistedOrder[]) => number> = {
  'gross-revenue': (list) => list.reduce((sum, order) => sum + orderTotal(order), 0),
  'average-order-value': (list) => (list.length ? list.reduce((sum, order) => sum + orderTotal(order), 0) / list.length : 0),
};

const countMetricValues: Record<string, (list: PersistedOrder[]) => number> = {
  'total-orders': (list) => list.length,
  'products-sold': (list) => list.reduce((sum, order) => sum + unitsInOrder(order), 0),
};

export default defineEventHandler(async (event) => {
  const requester = requireRequester(event);
  if (!requester.isAdmin) throw createError({ statusCode: 403, statusMessage: 'Forbidden' });

  const type = String(getRouterParam(event, 'type') || '').toLowerCase();
  const query = typeof getQuery === 'function' ? getQuery(event) : ((event as { query?: Record<string, unknown> }).query ?? {});
  const requestedCurrency = parseNormalizedCurrency(query.currency);

  const monetaryMetric = monetaryMetricValues[type];
  if (monetaryMetric) {
    const allOrders = await orders.list();
    const filteredOrders = requestedCurrency ? allOrders.filter((order) => resolveOrderCurrency(order) === requestedCurrency) : allOrders;
    const byCurrency: Partial<Record<Currency, number>> = {};

    for (const code of supportedCurrencies) {
      const group = filteredOrders.filter((order) => resolveOrderCurrency(order) === code);
      if (group.length > 0) {
        byCurrency[code] = roundTwo(monetaryMetric(group));
      }
    }

    const primaryCurrency =
      requestedCurrency ??
      (byCurrency[STOREFRONT_CURRENCY] !== undefined
        ? STOREFRONT_CURRENCY
        : supportedCurrencies.find((code) => byCurrency[code] !== undefined)) ??
      STOREFRONT_CURRENCY;

    if (requestedCurrency && byCurrency[requestedCurrency] === undefined) {
      byCurrency[requestedCurrency] = 0;
    }

    return {
      status: 'success',
      data: {
        total: byCurrency[primaryCurrency] ?? 0,
        currency: primaryCurrency,
        byCurrency,
      },
    };
  }

  const countMetric = countMetricValues[type];
  const allOrders = countMetric ? await orders.list() : [];
  const filteredOrders =
    countMetric && requestedCurrency ? allOrders.filter((order) => resolveOrderCurrency(order) === requestedCurrency) : allOrders;
  const total = countMetric ? countMetric(filteredOrders) : getOrderWidgetTotal(type);

  return {
    status: 'success',
    data: {
      total: roundTwo(total),
    },
  };
});
