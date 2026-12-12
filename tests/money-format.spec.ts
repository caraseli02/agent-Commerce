import { describe, expect, it } from 'vitest';
import { currencyDisplayLabel, formatLei, formatMoney } from '../helpers/money-format';
import { STOREFRONT_CURRENCY } from '../types/order/currency';

const NBSP = String.fromCharCode(160);

describe('formatLei', () => {
  it('always shows two decimals joined to the currency by a non-breaking space', () => {
    expect(formatLei(19.9)).toBe(`19.90${NBSP}Lei`);
    expect(formatLei(285)).toBe(`285.00${NBSP}Lei`);
    expect(formatLei('1499.99')).toBe(`1499.99${NBSP}Lei`);
  });

  it('falls back to zero for missing or invalid amounts', () => {
    expect(formatLei(undefined)).toBe(`0.00${NBSP}Lei`);
    expect(formatLei(Number.NaN)).toBe(`0.00${NBSP}Lei`);
  });
});

describe('formatMoney', () => {
  it('formats RON and Lei variants identically', () => {
    expect(formatMoney(19.9, 'RON')).toBe(`19.90${NBSP}Lei`);
    expect(formatMoney(19.9, 'ron')).toBe(`19.90${NBSP}Lei`);
    expect(formatMoney(19.9, 'Lei')).toBe(`19.90${NBSP}Lei`);
    expect(currencyDisplayLabel('RON')).toBe('Lei');
  });

  it('formats EUR amounts with the euro sign', () => {
    expect(formatMoney(84.9, 'EUR')).toBe('€84.90');
    expect(formatMoney('1200', 'eur')).toBe('€1200.00');
    expect(formatMoney(undefined, 'EUR')).toBe('€0.00');
    expect(currencyDisplayLabel('EUR')).toBe('€');
  });

  it('falls back to the storefront currency when currency is omitted or unrecognized', () => {
    expect(formatMoney(42, undefined)).toBe(formatMoney(42, STOREFRONT_CURRENCY));
    expect(formatMoney(42, 'USD')).toBe(formatMoney(42, STOREFRONT_CURRENCY));
  });
});
