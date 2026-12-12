<script setup lang="ts">
import { InfoIcon } from '@lucide/vue';
import type { PropType } from 'vue';
import { OrderType } from '~~/types';
import type { PaymentSummaryInterface } from '~~/types';
import { formatMoney } from '~~/helpers/money-format';

const props = defineProps({
  orderPaySum: {
    type: Object as PropType<PaymentSummaryInterface>,
    required: true,
  },
});

const shippingCost = computed(() => {
  return props.orderPaySum.shippingCost;
});
const shippingText = computed(() => props.orderPaySum.shippingText);
</script>

<template>
  <div class="flex flex-col gap-4 w-full order-2">
    <header class="w-full text-sm font-semibold leading-6 text-foreground">Order Payment Summary</header>
    <section class="flex flex-col gap-2">
      <!-- Display Subtotal -->
      <div class="flex gap-2 justify-between w-full text-sm font-medium leading-6">
        <div class="text-muted-foreground">Subtotal</div>
        <div class="text-foreground">{{ formatMoney(props.orderPaySum?.subtotal, props.orderPaySum?.currency) }}</div>
      </div>
      <!-- Display Discount and its computed value -->
      <div class="flex gap-2 justify-between w-full text-sm leading-6">
        <div class="flex gap-5 justify-between whitespace-nowrap">
          <div class="font-medium text-muted-foreground">Discount</div>
          <div class="text-foreground">{{ props.orderPaySum?.discountPercentage }} %</div>
        </div>
        <div class="font-medium text-foreground">{{ formatMoney(props.orderPaySum?.discountAmount, props.orderPaySum?.currency) }}</div>
      </div>
      <!-- Handling Charge -->
      <div class="flex gap-5 text-sm leading-6">
        <div class="flex flex-col md:flex-row justify-between md:justify-start w-full gap-2 font-medium text-muted-foreground">
          <div class="flex gap-2">
            Handling Charge
            <InfoIcon class="shrink-0 my-auto w-4 aspect-square text-muted-foreground" />
          </div>
          <div>Small order charge</div>
        </div>
        <div class="flex justify-end text-foreground font-medium min-w-12 w-full">
          {{ formatMoney(props.orderPaySum?.handlingCharge, props.orderPaySum?.currency) }}
        </div>
      </div>
      <!-- Shipping Costs -->
      <div class="flex gap-5 text-sm leading-6">
        <div class="flex flex-col md:flex-row justify-between md:justify-start w-full gap-2 font-medium text-muted-foreground">
          <div class="flex gap-2">
            Shipping
            <InfoIcon class="shrink-0 my-auto w-4 aspect-square text-muted-foreground" />
          </div>
          <div>{{ shippingText }}</div>
        </div>
        <div class="flex justify-end text-foreground font-medium min-w-12 w-full">
          {{ formatMoney(shippingCost, props.orderPaySum?.currency) }}
        </div>
      </div>
      <!-- Tax Information -->
      <div class="flex gap-2 justify-between w-full text-sm leading-6">
        <div class="flex gap-5 justify-between whitespace-nowrap">
          <div class="flex gap-2 font-medium text-muted-foreground">
            <div>Tax:</div>
            <InfoIcon class="shrink-0 my-auto w-4 aspect-square text-muted-foreground" />
          </div>
          <div class="text-foreground">({{ props.orderPaySum?.taxPercentage }} %)</div>
        </div>
        <div class="font-medium text-foreground">{{ formatMoney(props.orderPaySum?.taxAmount, props.orderPaySum?.currency) }}</div>
      </div>
      <!-- Totals for Backorder and Stock Items -->
      <div v-if="props.orderPaySum.orderType === OrderType.Mixed" class="flex gap-2 justify-between w-full text-foreground">
        <div class="text-xl leading-9">Backorder Items Total</div>
        <div class="text-2xl font-semibold leading-9">
          {{ formatMoney(props.orderPaySum?.backorderItemsTotal, props.orderPaySum?.currency) }}
        </div>
      </div>
      <div v-if="props.orderPaySum.orderType === OrderType.Mixed" class="flex gap-2 justify-between w-full text-foreground">
        <div class="text-xl leading-9">Stock Items Total</div>
        <div class="text-2xl font-semibold leading-9">
          {{ formatMoney(props.orderPaySum?.stockItemsTotal, props.orderPaySum?.currency) }}
        </div>
      </div>
      <!-- Final Order Totals -->
      <UiSeparator class="bg-accent" />
      <div class="flex gap-2 justify-between w-full text-foreground">
        <div class="text-xl leading-9">Order Total</div>
        <div class="text-2xl font-semibold leading-9">{{ formatMoney(props.orderPaySum?.orderTotal, props.orderPaySum?.currency) }}</div>
      </div>
      <div v-if="props.orderPaySum.orderType === OrderType.Mixed" class="flex gap-2 justify-between w-full text-foreground">
        <div class="text-xl leading-9">Payable now</div>
        <div class="text-2xl font-semibold leading-9">{{ formatMoney(props.orderPaySum?.payableNow, props.orderPaySum?.currency) }}</div>
      </div>
    </section>
  </div>
</template>

<style scoped></style>
