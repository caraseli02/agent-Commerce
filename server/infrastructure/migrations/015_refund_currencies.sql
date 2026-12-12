ALTER TABLE checkout_refunds
  DROP CONSTRAINT checkout_refunds_currency_check,
  ADD CONSTRAINT checkout_refunds_currency_check
    CHECK (currency IN ('RON', 'EUR'));
