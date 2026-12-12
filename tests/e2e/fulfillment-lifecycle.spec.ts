import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { getCheckoutDatabase } from '../../server/infrastructure/checkout-database';

test.setTimeout(90_000);

const ISO_TIMESTAMP_PATTERN = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

const resetBrowserSession = async (page: Page) => {
  await page.context().clearCookies();
  if (page.url().startsWith('http')) {
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
  }
};

const signInAsCustomerDemo = async (page: Page) => {
  await resetBrowserSession(page);
  await page.goto('/?signin=true', { waitUntil: 'networkidle' });
  await page.getByRole('radio', { name: 'Customer Demo' }).click();
  await expect(page.getByLabel('E-mail or client code')).toHaveValue('customer@demo.com');
  const signInButton = page.locator('button').filter({ hasText: /^\s*Sign In\s*$/ });
  const [loginResponse] = await Promise.all([
    page.waitForResponse((response) => response.url().includes('/api/auth/login') && response.request().method() === 'POST'),
    signInButton.click(),
  ]);
  expect(loginResponse.ok()).toBe(true);
  await expect(page).toHaveURL(/\/dashboard\/client\?tab=home/);
  return (await loginResponse.json()).data.token as string;
};

const signInAsAdminPreview = async (page: Page) => {
  await resetBrowserSession(page);
  await page.goto('/?signin=true', { waitUntil: 'networkidle' });
  await page.getByRole('radio', { name: 'Admin Preview' }).click();
  const signInButton = page.locator('button').filter({ hasText: /^\s*Sign In\s*$/ });
  const [loginResponse] = await Promise.all([
    page.waitForResponse((response) => response.url().includes('/api/auth/login') && response.request().method() === 'POST'),
    signInButton.click(),
  ]);
  expect(loginResponse.ok()).toBe(true);
  await expect(page).toHaveURL(/\/dashboard\/orders$/);
};

const createPaidOrderForCustomer = async (page: Page, token: string) => {
  const headers = { authorization: `Bearer ${token}` };
  await page.request.delete('/api/cart', { headers, data: { products: ['prod-1', 'prod-2'] } });
  const cartResponse = await page.request.post('/api/cart', {
    headers,
    data: { products: [{ id: 'prod-1', stock: 1, isFolder: false }] },
  });
  expect(cartResponse.ok()).toBe(true);
  const cart = (await cartResponse.json()).data as { _id: string };

  const priceResponse = await page.request.post('/api/orders/price', {
    headers,
    data: { order: { cartId: cart._id } },
  });
  expect(priceResponse.ok()).toBe(true);
  const review = (await priceResponse.json()).data.review as { cartRevision: string; quoteFingerprint: string };

  const orderResponse = await page.request.post('/api/orders/new', {
    headers,
    data: {
      cartId: cart._id,
      reviewedCartRevision: review.cartRevision,
      reviewedQuoteFingerprint: review.quoteFingerprint,
      checkoutRequestId: `e2e-fulfil-${randomUUID()}`,
      type: 0,
      shippingDetails: { address: { name1: 'Calle Mayor 10' }, billingAddress: { name1: 'Calle Mayor 10' } },
      paymentDetails: { type: 0 },
      notes: [],
    },
  });
  expect(orderResponse.ok()).toBe(true);
  const orderId = (await orderResponse.json()).data.orderId as string;

  const database = await getCheckoutDatabase();
  const [existingPayment] = await database.query<{ id: string }>('SELECT id FROM checkout_payments WHERE order_id = $1 LIMIT 1', [orderId]);
  const paymentId = existingPayment?.id ?? `pay-e2e-${randomUUID().slice(0, 8)}`;
  const nowIso = new Date().toISOString();
  if (existingPayment) {
    await database.execute(
      `UPDATE checkout_payments
       SET status = 'PAID', updated_at = $2
       WHERE id = $1`,
      [paymentId, nowIso],
    );
  } else {
    await database.execute(
      `INSERT INTO checkout_payments
         (id, order_id, payload_json, created_at, status, amount_minor, currency, updated_at, stripe_payment_intent_id)
       VALUES ($1, $2, '{}', $3, 'PAID', 1200, 'RON', $3, $4)`,
      [paymentId, orderId, nowIso, `pi_e2e_${randomUUID().slice(0, 8)}`],
    );
  }
  const [orderRow] = await database.query<{ payload_json: string }>('SELECT payload_json FROM checkout_orders WHERE id = $1', [orderId]);
  const payload = JSON.parse(orderRow!.payload_json) as {
    order: { paymentDetails: { status: number } };
  };
  payload.order.paymentDetails.status = 1;
  await database.execute('UPDATE checkout_orders SET paid_by_payment_id = $2, payload_json = $3 WHERE id = $1', [
    orderId,
    paymentId,
    JSON.stringify(payload),
  ]);

  return { orderId, paymentId };
};

test.describe('Manual fulfillment lifecycle E2E (#884)', () => {
  test('denies unauthenticated/demo operator calls and projects fulfillment tracking and attention cleanly across desktop and mobile', async ({
    page,
  }) => {
    const runtimeErrors: string[] = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (/hydration|mismatch/i.test(message.text())) runtimeErrors.push(message.text());
    });

    const token = await signInAsCustomerDemo(page);

    // 1) Security: anonymous and demo-token calls never access operator fulfillment endpoints.
    expect((await page.request.get('/api/operator/orders/ord-1/fulfillment')).status()).toBe(401);
    expect(
      (
        await page.request.get('/api/operator/orders/ord-1/fulfillment', {
          headers: { authorization: `Bearer demo-token::mock-admin-1::${Date.now()}` },
        })
      ).status(),
    ).toBe(401);

    const { orderId, paymentId } = await createPaidOrderForCustomer(page, token);
    const database = await getCheckoutDatabase();

    // 2) Before operator initialization, buyer sees Pending fallback and no fulfillment row exists.
    await page.goto(`/order-summary/${orderId}`, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('buyer-fulfillment-summary')).toContainText('Pending');
    const preRows = await database.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM order_fulfillment WHERE order_id = $1', [
      orderId,
    ]);
    expect(Number(preRows[0]?.count ?? 0)).toBe(0);

    // 3) Advance durable fulfillment to Dispatched with manual tracking and verify customer views on desktop & mobile.
    const baseMs = Date.now();
    const dispatchedAt = new Date(baseMs).toISOString();
    await database.execute(
      `INSERT INTO order_fulfillment
         (order_id, state, version, tracking_provider, tracking_number, shipment_reference, updated_by, updated_at)
       VALUES ($1, 'Dispatched', 3, 'Correos Express', 'ES-E2E-884', 'SHP-E2E-884', 'cus_e2e_op', $2)`,
      [orderId, dispatchedAt],
    );
    await database.execute(
      `INSERT INTO order_fulfillment_events
         (id, order_id, event_type, from_state, to_state, version, actor_id, idempotency_key, request_fingerprint,
          tracking_provider, tracking_number, shipment_reference, created_at)
       VALUES
         ($1, $2, 'initialized', NULL, 'Processing', 1, 'cus_e2e_op', NULL, 'init', NULL, NULL, NULL, $3),
         ($4, $2, 'transition', 'Processing', 'Packaging', 2, 'cus_e2e_op', $5, 'pkg', NULL, NULL, NULL, $3),
         ($6, $2, 'transition', 'Packaging', 'Dispatched', 3, 'cus_e2e_op', $7, 'disp',
          'Correos Express', 'ES-E2E-884', 'SHP-E2E-884', $3)`,
      [
        `fevt_${randomUUID().replaceAll('-', '')}`,
        orderId,
        dispatchedAt,
        `fevt_${randomUUID().replaceAll('-', '')}`,
        `e2e-pkg-${orderId}`,
        `fevt_${randomUUID().replaceAll('-', '')}`,
        `e2e-disp-${orderId}`,
      ],
    );

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(`/order-summary/${orderId}`, { waitUntil: 'networkidle' });
      const summary = page.getByTestId('buyer-fulfillment-summary');
      await expect(summary).toContainText('Dispatched');
      await expect(summary).toContainText('Correos Express');
      await expect(page.getByTestId('buyer-tracking-number')).toHaveText('ES-E2E-884');
      await expect(summary).toContainText('SHP-E2E-884');
      expect(await page.locator('body').innerText()).not.toMatch(ISO_TIMESTAMP_PATTERN);

      await summary.getByRole('button', { name: 'Track Order', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('order-tracking-number')).toHaveText('ES-E2E-884');
      await expect(dialog).toContainText('Correos Express');
      await expect(dialog).toContainText('Dispatched');
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/dashboard/client?tab=orders', { waitUntil: 'networkidle' });
    await expect(page.getByRole('region', { name: 'Data table' })).toContainText('Dispatched');

    // 4) Record a durable refund on the Dispatched order and verify admin list, filter tab, and detail show Needs attention.
    const refundAt = new Date(baseMs + 500).toISOString();
    await database.execute(
      `INSERT INTO checkout_refunds (
         id, payment_id, stripe_payment_intent_id, amount_minor, currency, reason, status,
         stripe_refund_id, create_started_at, created_at, updated_at
       ) VALUES ($1, $2, $3, 100, 'RON', 'requested_by_customer', 'PENDING', NULL, $4, $4, $4)`,
      [`ref-e2e-${randomUUID().slice(0, 8)}`, paymentId, `pi_e2e_${randomUUID().slice(0, 8)}`, refundAt],
    );

    await signInAsAdminPreview(page);
    await page
      .getByTestId('order-filter-tabs')
      .getByRole('button', { name: /Dispatched/i })
      .click();
    await expect(page.getByRole('region', { name: 'Data table' })).toContainText('Dispatched');
    await expect(page.getByRole('region', { name: 'Data table' })).toContainText('Needs attention');

    await page.goto(`/dashboard/orders/${orderId}`, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('admin-fulfillment-summary')).toContainText('Dispatched');
    await expect(page.getByTestId('admin-fulfillment-summary')).toContainText('ES-E2E-884');
    await expect(page.getByTestId('admin-fulfillment-attention')).toBeVisible();
    expect(await page.locator('body').innerText()).not.toMatch(ISO_TIMESTAMP_PATTERN);

    // 5) Operator resolves attention and delivers order; admin detail clears alert and buyer sees Delivered without leaked notes.
    const resolvedAt = new Date(baseMs + 2000).toISOString();
    const deliveredAt = new Date(baseMs + 3000).toISOString();
    await database.execute(
      `INSERT INTO order_fulfillment_events
         (id, order_id, event_type, from_state, to_state, version, actor_id, idempotency_key, request_fingerprint,
          note, attention_signal_at, created_at)
       VALUES
         ($1, $2, 'attention_resolved', 'Dispatched', 'Dispatched', 4, 'cus_e2e_op', $3, 'resolve',
          'Handled manually', $4, $4),
         ($5, $2, 'transition', 'Dispatched', 'Delivered', 5, 'cus_e2e_op', $6, 'deliv',
          NULL, NULL, $7)`,
      [
        `fevt_${randomUUID().replaceAll('-', '')}`,
        orderId,
        `e2e-resolve-${orderId}`,
        resolvedAt,
        `fevt_${randomUUID().replaceAll('-', '')}`,
        `e2e-deliv-${orderId}`,
        deliveredAt,
      ],
    );
    await database.execute(
      `UPDATE order_fulfillment
       SET state = 'Delivered',
           version = 5,
           updated_by = 'cus_e2e_op',
           updated_at = $2
       WHERE order_id = $1`,
      [orderId, deliveredAt],
    );

    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByTestId('admin-fulfillment-summary')).toContainText('Delivered');
    await expect(page.getByTestId('admin-fulfillment-attention')).toHaveCount(0);

    await signInAsCustomerDemo(page);
    await page.goto(`/order-summary/${orderId}`, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('buyer-fulfillment-summary')).toContainText('Delivered');
    expect(await page.locator('body').innerText()).not.toContain('Handled manually');
    expect(runtimeErrors).toEqual([]);
  });
});
