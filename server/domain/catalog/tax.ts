export const SPANISH_STANDARD_VAT_RATE = 0.21;

// Explicit per-category Spanish IVA rates for all supported demo categories.
// Unknown or unconfigured categories fail closed rather than assuming a rate.
export const catalogCategoryVatRates: Readonly<Record<string, number>> = {
  Semiconductors: SPANISH_STANDARD_VAT_RATE,
  Passives: SPANISH_STANDARD_VAT_RATE,
  Audio: SPANISH_STANDARD_VAT_RATE,
  Electronics: SPANISH_STANDARD_VAT_RATE,
  Peripherals: SPANISH_STANDARD_VAT_RATE,
  Wearables: SPANISH_STANDARD_VAT_RATE,
  Tools: SPANISH_STANDARD_VAT_RATE,
  Accessories: SPANISH_STANDARD_VAT_RATE,
  Office: SPANISH_STANDARD_VAT_RATE,
  Home: SPANISH_STANDARD_VAT_RATE,
};

export const resolveCategoryVatRate = (category: unknown): number | null => {
  if (typeof category !== 'string' || !category.trim()) return null;
  return Object.prototype.hasOwnProperty.call(catalogCategoryVatRates, category) ? (catalogCategoryVatRates[category] ?? null) : null;
};

export const divideRoundHalfUp = (numerator: number, denominator: number): number => {
  if (!Number.isSafeInteger(numerator) || numerator < 0) {
    throw new RangeError('numerator must be a non-negative safe integer');
  }
  if (!Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new RangeError('denominator must be a positive safe integer');
  }
  const quotient = Math.floor(numerator / denominator);
  const remainder = numerator % denominator;
  return remainder * 2 >= denominator ? quotient + 1 : quotient;
};

/**
 * Extracts VAT from a VAT-inclusive gross amount in integer minor units (cents):
 *   net = round_half_up(gross / (1 + vatRate))
 *   vat = gross - net
 * Computed in integer basis points (10_000 = 100%) to avoid IEEE-754 drift.
 */
export const extractInclusiveVatMinor = (grossMinor: number, vatRate: number): number => {
  if (!Number.isSafeInteger(grossMinor) || grossMinor < 0) {
    throw new RangeError('grossMinor must be a non-negative safe integer');
  }
  if (!Number.isFinite(vatRate) || vatRate < 0) {
    throw new RangeError('vatRate must be a non-negative finite number');
  }
  if (grossMinor === 0 || vatRate === 0) return 0;
  const rateBasisPoints = Math.round(vatRate * 10_000);
  const netMinor = divideRoundHalfUp(grossMinor * 10_000, 10_000 + rateBasisPoints);
  return grossMinor - netMinor;
};
