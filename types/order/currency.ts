export const supportedCurrencies = ['RON', 'EUR'] as const;
export type Currency = (typeof supportedCurrencies)[number];

export const STOREFRONT_CURRENCY: Currency = 'RON';

export const parseCurrency = (value: unknown): Currency | null =>
  typeof value === 'string' && supportedCurrencies.some((currency) => currency === value) ? (value as Currency) : null;

export const parseNormalizedCurrency = (value: unknown): Currency | null =>
  typeof value === 'string' ? parseCurrency(value.toUpperCase()) : null;
