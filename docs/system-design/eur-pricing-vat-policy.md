# EUR Pricing, Spanish VAT Policy, and Transition Contract (#882)

## Scope & Decisions

- **Storefront currency:** New MVP quotes, Stripe PaymentIntents, and newly created Orders use **EUR** (`STOREFRONT_CURRENCY = 'EUR'`). Sample EUR prices reuse the existing static Catalog numeric values without FX conversion.
- **Historical RON orders:** Pre-existing `'RON'` Orders, Payments, and Refunds remain `'RON'` with their persisted `payload_json`, legacy 19% VAT-exclusive totals, and historical small-order charges untouched. Historical snapshots are never mutated or reinterpreted as EUR.
- **Small-order charge (D3):** Dropped in EUR (`smallOrderTiers = []`, `smallOrderCharge = 0`). Historic RON snapshots preserve their stored `smallOrderCharge`.

## Explicit Per-Category VAT Policy

- Seller origin: mainland Spain, delivering to mainland Spain and the Balearic Islands (same standard Spanish IVA rate of **21%** = `0.21`).
- Rates are configured explicitly per category in `server/domain/catalog/tax.ts` (`catalogCategoryVatRates`). Every current demo SKU category (`Semiconductors`, `Passives`, `Audio`, `Electronics`, `Peripherals`, `Wearables`, `Tools`, `Accessories`, `Office`, `Home`) maps to `0.21`.
- Unknown or missing categories fail closed (`{ kind: 'tax-unavailable', productId }`) rather than silently defaulting.

## VAT-Inclusive Integer-Cent Arithmetic & Rounding

Catalog and shipping prices are **VAT-inclusive** (`pricesIncludeVat = true`): the shown price is the gross payable amount.

All VAT extraction happens in **integer minor units (EUR cents)** using basis-point half-up division (`divideRoundHalfUp`):

1. For each merchandise line with gross `lineTotalMinor` and category `vatRate` (`2100` basis points for `0.21`):
   - `netMinor = round_half_up(lineTotalMinor * 10_000 / (10_000 + rateBasisPoints))`
   - `lineVatMinor = lineTotalMinor - netMinor`
2. Aggregate merchandise VAT is the sum of extracted line VATs:
   - `merchandiseVatMinor = sum(line.vatTotal.minor)`
3. Shipping VAT is extracted separately from the VAT-inclusive shipping charge `shippingTotalMinor`:
   - `shippingVatMinor = extractInclusiveVatMinor(shippingTotalMinor, SPANISH_STANDARD_VAT_RATE)`
4. Order totals:
   - `vatTotalMinor = merchandiseVatMinor + shippingVatMinor`
   - `grandTotalMinor = merchandiseTotalMinor + smallOrderChargeMinor + shippingTotalMinor` (VAT is already included in merchandise and shipping prices, so it is never added on top).

## Integrity & Anti-Tampering Boundaries

- Browser requests no longer supply `currency: 'ron'`; server quote currency is authoritative.
- `place-order` rejects mismatched client currency (`currency_mismatch`), mixed-currency or invalid-total quotes (`invalid_quote`), and stale cart revisions / quote fingerprints (`cart_changed`, `quote_changed`) before any inventory reservation, order write, or Stripe PaymentIntent creation.
- Retrying the same logical checkout returns the existing durable Order snapshot without repricing.
