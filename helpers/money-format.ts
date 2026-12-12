import { parseNormalizedCurrency, STOREFRONT_CURRENCY, type Currency } from '~~/types/order/currency';

/** Non-breaking space, so the currency never wraps onto its own line. */
const NBSP = String.fromCharCode(160);

const resolveDisplayCurrency = (currency?: Currency | string | null): Currency => {
  if (typeof currency === 'string' && currency.trim().toUpperCase() === 'LEI') {
    return 'RON';
  }
  return parseNormalizedCurrency(currency) ?? STOREFRONT_CURRENCY;
};

export const currencyDisplayLabel = (currency?: Currency | string | null): string =>
  resolveDisplayCurrency(currency) === 'EUR' ? '€' : 'Lei';

/** Formats a monetary amount for display in the record's currency with exactly two decimals. */
export const formatMoney = (amount: number | string | null | undefined, currency?: Currency | string | null): string => {
  const value = Number(amount);
  const formatted = (Number.isFinite(value) ? value : 0).toFixed(2);
  return resolveDisplayCurrency(currency) === 'EUR' ? `€${formatted}` : `${formatted}${NBSP}Lei`;
};

/** Formats a RON amount for storefront display with exactly two decimals. */
export const formatLei = (amount: number | string | null | undefined): string => formatMoney(amount, 'RON');
