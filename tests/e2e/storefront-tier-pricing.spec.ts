import { expect, test } from '@playwright/test';
import { clearGuestCart, visit } from '../playwright-support/runtime';

for (const [quantity, unitPrice, subtotal] of [
  [1, '€84.90', '€84.90'],
  [5, '€81.50', '€407.50'],
] as const) {
  test(`STM32 search, detail and cart agree on VAT-inclusive EUR pricing at quantity ${quantity}`, async ({ page }) => {
    await visit(page, '/search?keyword=STM32');
    await clearGuestCart(page);
    await expect(page.getByText('Price (incl. VAT)', { exact: true })).toBeVisible();
    const tier = page.getByText(`${quantity}+`, { exact: true });
    await expect(tier.locator('..').getByText(unitPrice, { exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'STM32F407VGT6 Microcontroller', exact: true }).last().click();
    const panel = page.getByTestId('product-purchase-panel');
    await expect(panel.getByText('Price (incl. VAT)', { exact: true })).toBeVisible();
    const add = panel.getByRole('button', { name: /add to cart/i });
    await expect(add).toBeEnabled();
    await panel.getByText(`${quantity}+`, { exact: true }).filter({ visible: true }).click();
    await expect(panel.getByRole('spinbutton')).toHaveValue(String(quantity));
    await expect(panel.getByText(`${unitPrice} (${quantity}+)`, { exact: true })).toBeVisible();
    await Promise.all([
      page.waitForResponse((response) => response.url().includes('/api/cart') && response.request().method() === 'POST' && response.ok()),
      add.click(),
    ]);

    await page.getByRole('button', { name: 'Open shopping cart' }).click();
    const cart = page.getByRole('dialog', { name: 'Shopping Cart' });
    await expect(cart.getByRole('spinbutton')).toHaveValue(String(quantity));
    await expect(cart.getByText(`${unitPrice} (${quantity}+) incl. VAT`, { exact: true })).toBeVisible();
    await expect(cart.getByText('Subtotal', { exact: true }).locator('..')).toContainText(subtotal);

    await cart.getByRole('link', { name: 'Go to Checkout' }).click();
    await expect(page.getByText('(VAT 21% incl.)', { exact: true })).toBeVisible();
    const expand = page.getByRole('button', { name: /show details for STM32/i });
    if (await expand.isVisible()) await expand.click();
    await expect(page.getByText('Unit Price', { exact: true }).locator('..')).toContainText(unitPrice);
    await expect(page.getByText('Subtotal', { exact: true }).first().locator('..')).toContainText(subtotal);
  });
}
