import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { FormSelectOption } from '~~/types';
import { STOREFRONT_CURRENCY } from '~~/types/order/currency';

export const storefrontCurrencyOption: FormSelectOption =
  STOREFRONT_CURRENCY === 'EUR' ? { label: 'EUR', value: 'eur' } : { label: 'Lei', value: 'ron' };

export const useRegionalPreferencesStore = defineStore('regional-preferences-store', () => {
  const currency = ref<FormSelectOption>({ ...storefrontCurrencyOption });

  const setCurrency = (_option: FormSelectOption) => {
    currency.value = { ...storefrontCurrencyOption };
  };

  return {
    currency,
    setCurrency,
  };
});
