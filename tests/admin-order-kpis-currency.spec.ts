import { beforeAll, describe, expect, it, vi } from 'vitest';

const persistedOrders = [
  { _id: 'o-ron-1', money: { total: 100, currency: 'RON' }, products: [{ stock: 2 }] },
  { _id: 'o-ron-2', total: 50, products: [{ stock: 1 }] },
  { _id: 'o-eur-1', money: { total: 80, currency: 'EUR' }, products: [{ stock: 3 }] },
  { _id: 'o-eur-2', money: { total: 40, currency: 'EUR' }, products: [{ stock: 1 }] },
];

vi.mock('~~/server/domain/orders', () => ({
  orders: { list: vi.fn(async () => persistedOrders) },
}));

type WidgetResult = {
  status: string;
  data: {
    total: number;
    currency?: string;
    byCurrency?: Record<string, number>;
  };
};
type Handler = (event: unknown) => Promise<WidgetResult>;

const adminToken = () => `Bearer demo-token::mock-admin-1::${Date.now()}`;
const customerToken = () => `Bearer demo-token::mock-customer-1::${Date.now()}`;

describe('admin order KPIs grouped by currency', () => {
  let handler: Handler;

  beforeAll(async () => {
    vi.stubGlobal('defineEventHandler', (fn: unknown) => fn);
    vi.stubGlobal('getHeaders', (event: { headers?: Record<string, string> }) => event.headers || {});
    vi.stubGlobal('getRouterParam', (event: { type: string }) => event.type);
    vi.stubGlobal('getQuery', (event: { query?: Record<string, unknown> }) => event.query || {});
    vi.stubGlobal('useRuntimeConfig', () => ({ public: { MOCK_MODE: 'true' } }));
    vi.stubGlobal('createError', (input: { statusCode: number }) => Object.assign(new Error(String(input.statusCode)), input));
    handler = ((await import('../server/api/dashboard/orders/admin/[type].get')) as { default: Handler }).default;
  });

  const call = (type: string, query?: Record<string, unknown>, authorization = adminToken()) =>
    handler({ type, query, headers: { authorization } });

  it('never sums RON and EUR order totals together and reports per-currency totals and averages', async () => {
    const gross = await call('gross-revenue');
    expect(gross.data).toEqual({
      total: 120,
      currency: 'EUR',
      byCurrency: { RON: 150, EUR: 120 },
    });

    const aov = await call('average-order-value');
    expect(aov.data).toEqual({
      total: 60,
      currency: 'EUR',
      byCurrency: { RON: 75, EUR: 60 },
    });
  });

  it('filters metrics by currency when ?currency= is provided', async () => {
    const eurGross = await call('gross-revenue', { currency: 'EUR' });
    expect(eurGross.data).toEqual({
      total: 120,
      currency: 'EUR',
      byCurrency: { EUR: 120 },
    });

    const ronAov = await call('average-order-value', { currency: 'ron' });
    expect(ronAov.data).toEqual({
      total: 75,
      currency: 'RON',
      byCurrency: { RON: 75 },
    });

    const eurCount = await call('total-orders', { currency: 'EUR' });
    expect(eurCount.data).toEqual({ total: 2 });
  });

  it('keeps non-admin requests forbidden', async () => {
    await expect(call('gross-revenue', undefined, customerToken())).rejects.toMatchObject({ statusCode: 403 });
  });
});
