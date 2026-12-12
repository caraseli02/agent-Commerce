<template>
  <div class="flex flex-col gap-4 text-sm text-foreground">
    <p>
      Orders from {{ formatMoney(tier.min, currency) }} to below {{ formatMoney(tier.max, currency) }} excluding VAT have a
      {{ formatMoney(tier.price, currency) }} handling charge.
    </p>
    <p>Delivery is charged separately. The Payment Summary includes this handling charge in your total.</p>
  </div>
</template>

<script setup lang="ts">
import type { SmallOrderChargeTier } from '~~/helpers/order-money';
import { formatMoney } from '~~/helpers/money-format';
import type { Currency } from '~~/types/order/currency';

defineProps<{ tier: SmallOrderChargeTier; currency?: Currency }>();
</script>
