import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';
import { getCheckoutDatabase } from '../../server/infrastructure/checkout-database';

const signUpOperator = async (request: APIRequestContext, permissions: Array<'inventory:read' | 'inventory:write'>) => {
  const email = `op-e2e-${randomUUID().slice(0, 8)}@example.com`;
  const ip = `198.51.100.${Math.floor(Math.random() * 200) + 10}`;
  const response = await request.post('/api/auth/register', {
    headers: { 'x-forwarded-for': ip },
    data: {
      firstName: 'Dana',
      lastName: 'Operator',
      email,
      password: 'correct horse battery',
    },
  });
  expect(response.status()).toBe(201);
  const body = (await response.json()) as { token: string; user: { _id: string } };

  const database = await getCheckoutDatabase();
  for (const permission of permissions) {
    await database.execute(
      `INSERT INTO operator_grants (account_id, permission, granted_by)
       VALUES ($1, $2, 'e2e:operator-inventory-adjustments')
       ON CONFLICT DO NOTHING`,
      [body.user._id, permission],
    );
  }

  return { email, token: body.token, accountId: body.user._id };
};

const installSessionCookie = async (page: Page, testInfo: TestInfo, token: string) => {
  const domain = new URL(testInfo.project.use.baseURL as string).hostname;
  await page.context().addCookies([
    {
      name: 'token',
      value: token,
      domain,
      path: '/',
    },
  ]);
};

const resetInventoryState = async (onHand = 150) => {
  const database = await getCheckoutDatabase();
  await database.execute(
    'TRUNCATE checkout_stripe_webhook_events, checkout_claim_aliases, checkout_claims, checkout_payments, checkout_orders, checkout_reservations, checkout_inventory, checkout_carts CASCADE',
  );
  await database.execute('INSERT INTO checkout_inventory (product_id, on_hand, reserved) VALUES ($1, $2, 0)', ['prod-1', onHand]);
};

const trackRuntimeErrors = (page: Page, { allow503 = false, allow409 = false } = {}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' || /hydration/i.test(message.text())) {
      if (allow503 && message.text().includes('503')) return;
      if (allow409 && message.text().includes('409')) return;
      errors.push(`console: ${message.text()}`);
    }
  });
  page.on('response', (response) => {
    if (response.status() >= 500 && !(allow503 && response.status() === 503)) {
      errors.push(`http ${response.status()}: ${response.url()}`);
    }
  });
  return errors;
};

for (const viewport of [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  test.describe(`Operator stock adjustments (${viewport.name})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test.beforeEach(async () => {
      await resetInventoryState(150);
    });

    test('applies receipt above fixture cap and correction, then refreshes buyer availability and cart cap', async ({ page }, testInfo) => {
      const runtimeErrors = trackRuntimeErrors(page);
      const operator = await signUpOperator(page.request, ['inventory:read', 'inventory:write']);
      await installSessionCookie(page, testInfo, operator.token);

      await page.goto('/dashboard/operator/inventory', { waitUntil: 'networkidle' });
      await expect(page.getByTestId('operator-adjustment-panel')).toBeVisible();
      await expect(page.getByTestId('operator-inventory-on-hand-prod-1')).toHaveText('150');
      await expect(page.getByTestId('operator-inventory-available-prod-1')).toHaveText('150');

      // Select prod-1 via the product dropdown and receive +250 (150 -> 400, above fixture cap 150).
      await page.getByTestId('operator-adjustment-product').click();
      await page.getByTestId('operator-adjustment-option-prod-1').click();
      await expect(page.getByTestId('operator-adjustment-selected-summary')).toContainText('MCU-001');

      await page.getByTestId('operator-adjustment-quantity').fill('250');
      await page.getByTestId('operator-adjustment-reason').fill('Supplier receipt PO-845');
      await expect(page.getByTestId('operator-adjustment-preview')).toContainText('150 → 400');

      const [receiptResponse] = await Promise.all([
        page.waitForResponse((res) => res.url().includes('/api/operator/inventory/adjustments') && res.request().method() === 'POST'),
        page.getByTestId('operator-adjustment-submit').click(),
      ]);
      expect(receiptResponse.status()).toBe(201);
      await expect(page.getByTestId('operator-adjustment-success')).toContainText('+250 (150 → 400 on hand)');
      await expect(page.getByTestId('operator-inventory-on-hand-prod-1')).toHaveText('400');
      await expect(page.getByTestId('operator-inventory-available-prod-1')).toHaveText('400');

      // Record a -50 correction (400 -> 350).
      await page.getByTestId('operator-adjustment-mode-correction').click();
      await page.getByTestId('operator-adjustment-quantity').fill('50');
      await page.getByTestId('operator-adjustment-reason').fill('Cycle count correction');
      const [correctionResponse] = await Promise.all([
        page.waitForResponse((res) => res.url().includes('/api/operator/inventory/adjustments') && res.request().method() === 'POST'),
        page.getByTestId('operator-adjustment-submit').click(),
      ]);
      expect(correctionResponse.status()).toBe(201);
      await expect(page.getByTestId('operator-adjustment-success')).toContainText('-50 (400 → 350 on hand)');
      await expect(page.getByTestId('operator-inventory-on-hand-prod-1')).toHaveText('350');
      await expect(page.getByTestId('operator-inventory-available-prod-1')).toHaveText('350');
      await page.screenshot({ path: testInfo.outputPath(`operator-inventory-adjusted-${viewport.name}.png`), fullPage: true });

      // Verify layout does not overflow horizontally on desktop or mobile.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      expect(overflow).toBe(false);

      // Navigate to buyer PDP and verify live stock above the 150 fixture cap can be purchased.
      await page.goto('/product/prod-1', { waitUntil: 'networkidle' });
      const panel = page.getByTestId('product-purchase-panel');
      await expect(panel.getByText('350 in stock').filter({ visible: true })).toBeVisible();

      const qtyInput = panel.getByRole('spinbutton', { name: 'Quantity' });
      await expect(qtyInput).toHaveAttribute('max', '350');
      await qtyInput.fill('200');
      await qtyInput.blur();
      await expect(qtyInput).toHaveValue('200');

      const [addCartResponse] = await Promise.all([
        page.waitForResponse((res) => res.url().includes('/api/cart') && res.request().method() === 'POST'),
        panel.getByRole('button', { name: /add to cart/i }).click(),
      ]);
      expect(addCartResponse.ok()).toBe(true);
      await expect(panel.getByTestId('cart-qty-unchanged-hint')).toContainText('Already in your cart (qty 200)');
      await page.screenshot({ path: testInfo.outputPath(`buyer-pdp-restocked-${viewport.name}.png`), fullPage: true });

      expect(runtimeErrors).toEqual([]);
    });

    test('surfaces below-held rejection cleanly and reuses idempotency key on transient retry', async ({ page }, testInfo) => {
      const runtimeErrors = trackRuntimeErrors(page, { allow503: true, allow409: true });
      const operator = await signUpOperator(page.request, ['inventory:read', 'inventory:write']);
      await installSessionCookie(page, testInfo, operator.token);

      // Reserve 145 units in PostgreSQL so only 5 units are unheld (onHand=150, effectiveHeld=145).
      const database = await getCheckoutDatabase();
      const reservationId = `res-${randomUUID()}`;
      await database.execute(
        `INSERT INTO checkout_reservations (id, reservation_key, fingerprint, items_json, expires_at, status)
         VALUES ($1, $2, 'e2e-hold', $3, $4, 'active')`,
        [
          reservationId,
          `e2e-hold-${randomUUID()}`,
          JSON.stringify([{ productId: 'prod-1', immediateQuantity: 145, backorderQuantity: 0 }]),
          new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        ],
      );
      await database.execute('UPDATE checkout_inventory SET reserved = reserved + 145 WHERE product_id = $1', ['prod-1']);

      await page.goto('/dashboard/operator/inventory', { waitUntil: 'networkidle' });
      await expect(page.getByTestId('operator-inventory-on-hand-prod-1')).toHaveText('150');
      await expect(page.getByTestId('operator-inventory-held-prod-1')).toHaveText('145');
      await expect(page.getByTestId('operator-inventory-available-prod-1')).toHaveText('5');

      // Select prod-1 and submit invalid empty inputs -> client validation blocks submit.
      await page.getByTestId('operator-inventory-select-prod-1').click();
      await page.getByTestId('operator-adjustment-submit').click();
      await expect(page.getByTestId('operator-adjustment-quantity-error')).toBeVisible();
      await expect(page.getByTestId('operator-adjustment-reason-error')).toBeVisible();

      // Try correction -10 (140 < 145 held) -> real server returns 409 conflict without mutating stock.
      await page.getByTestId('operator-adjustment-mode-correction').click();
      await page.getByTestId('operator-adjustment-quantity').fill('10');
      await page.getByTestId('operator-adjustment-reason').fill('Write-down below holds');
      const [conflictResponse] = await Promise.all([
        page.waitForResponse((res) => res.url().includes('/api/operator/inventory/adjustments') && res.request().method() === 'POST'),
        page.getByTestId('operator-adjustment-submit').click(),
      ]);
      expect(conflictResponse.status()).toBe(409);
      await expect(page.getByTestId('operator-adjustment-error')).toContainText('145 unit(s) are held');
      await expect(page.getByTestId('operator-inventory-on-hand-prod-1')).toHaveText('150');
      await page.screenshot({ path: testInfo.outputPath(`operator-inventory-conflict-${viewport.name}.png`), fullPage: true });

      // Simulate a transient 503 failure on first attempt, then verify Retry reuses the same idempotencyKey.
      await page.getByTestId('operator-adjustment-mode-receipt').click();
      await page.getByTestId('operator-adjustment-quantity').fill('20');
      await page.getByTestId('operator-adjustment-reason').fill('Retry safe restock');

      const seenKeys: string[] = [];
      let failFirst = true;
      await page.route('**/api/operator/inventory/adjustments', async (route) => {
        const payload = route.request().postDataJSON() as { idempotencyKey: string };
        seenKeys.push(payload.idempotencyKey);
        if (failFirst) {
          failFirst = false;
          await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ statusMessage: 'Temporary timeout' }),
          });
          return;
        }
        await route.continue();
      });

      await page.getByTestId('operator-adjustment-submit').click();
      await expect(page.getByTestId('operator-adjustment-error')).toContainText('Retry with the same parameters');
      await expect(page.getByTestId('operator-adjustment-submit')).toHaveText('Retry adjustment');

      const [retryResponse] = await Promise.all([
        page.waitForResponse((res) => res.url().includes('/api/operator/inventory/adjustments') && res.request().method() === 'POST'),
        page.getByTestId('operator-adjustment-submit').click(),
      ]);
      expect(retryResponse.status()).toBe(201);
      expect(seenKeys).toHaveLength(2);
      expect(seenKeys[1]).toBe(seenKeys[0]);

      await expect(page.getByTestId('operator-adjustment-success')).toContainText('+20 (150 → 170 on hand)');
      await expect(page.getByTestId('operator-inventory-on-hand-prod-1')).toHaveText('170');
      await expect(page.getByTestId('operator-inventory-available-prod-1')).toHaveText('25');
      expect(runtimeErrors).toEqual([]);
    });

    test('refreshes zero stock on an open buyer PDP after operator restock and hides write UI without inventory:write', async ({
      page,
    }, testInfo) => {
      const runtimeErrors = trackRuntimeErrors(page);
      await resetInventoryState(0);

      const reader = await signUpOperator(page.request, ['inventory:read']);
      await installSessionCookie(page, testInfo, reader.token);

      await page.goto('/dashboard/operator/inventory', { waitUntil: 'networkidle' });
      await expect(page.getByTestId('operator-inventory-table')).toBeVisible();
      await expect(page.getByTestId('operator-adjustment-panel')).toHaveCount(0);

      // Read-only operator cannot mutate via POST either.
      const forbiddenPost = await page.request.post('/api/operator/inventory/adjustments', {
        headers: { Authorization: `Bearer ${reader.token}` },
        data: { productId: 'prod-1', delta: 5, reason: 'Unauthorized write', idempotencyKey: `ro-${randomUUID()}` },
      });
      expect(forbiddenPost.status()).toBe(403);

      // Buyer opens /product/prod-1 while stock is 0.
      await page.goto('/product/prod-1', { waitUntil: 'networkidle' });
      const panel = page.getByTestId('product-purchase-panel');
      await expect(panel.getByText(/backorder/i).filter({ visible: true })).toBeVisible();
      await expect(panel.getByRole('button', { name: /add to cart/i })).toBeDisabled();

      // Operator with write grant receives +220 (above 150 fixture cap).
      const writer = await signUpOperator(page.request, ['inventory:read', 'inventory:write']);
      const restockResponse = await page.request.post('/api/operator/inventory/adjustments', {
        headers: { Authorization: `Bearer ${writer.token}` },
        data: { productId: 'prod-1', delta: 220, reason: 'Emergency restock', idempotencyKey: `restock-${randomUUID()}` },
      });
      expect(restockResponse.status()).toBe(201);

      // Buyer clicks "Check stock again" without reloading and sees 220 in stock.
      await panel.getByRole('button', { name: 'Check stock again' }).click();
      await expect(panel.getByText('220 in stock').filter({ visible: true })).toBeVisible();
      await expect(panel.getByRole('button', { name: /add to cart/i })).toBeEnabled();
      expect(runtimeErrors).toEqual([]);
    });
  });
}
