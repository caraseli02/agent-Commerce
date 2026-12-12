import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { storefrontCurrencyOption, useRegionalPreferencesStore } from '../app/store/regionalPreferencesStore';

describe('regionalPreferencesStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('pins the currency to the single storefront currency even when setCurrency is called', () => {
    const store = useRegionalPreferencesStore();
    expect(store.currency).toEqual(storefrontCurrencyOption);

    store.setCurrency({ label: 'USD', value: 'usd' });
    expect(store.currency).toEqual(storefrontCurrencyOption);

    store.setCurrency({ label: 'EURO', value: 'euro' });
    expect(store.currency).toEqual(storefrontCurrencyOption);
  });
});
