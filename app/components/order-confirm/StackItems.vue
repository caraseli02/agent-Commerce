<script setup lang="ts">
import { InfoIcon } from '@lucide/vue';
import { breakpointsTailwind, useBreakpoints } from '@vueuse/core';
import ImageWithFallback from '~/components/global/ImageWithFallback.vue';
import { calculateOrderMoney, DEFAULT_ORDER_VAT_RATE } from '~~/helpers/order-money';
import { OrderType } from '~~/types';
import type { OrderInterface, OrderRequestInterface } from '~~/types';
import { useAuthStore } from '~/store/authStore';
import { toPersistedOrderLineMoneyView } from '~~/helpers/checkout-quote';
import { resolveOrderLineIdentity } from '~~/helpers/order-line-identity';
import { formatMoney } from '~~/helpers/money-format';
import { parseNormalizedCurrency } from '~~/types/order/currency';

const breakpoints = useBreakpoints(breakpointsTailwind);
const lgAndLarger = breakpoints.greaterOrEqual('lg'); // sm and larger
const generalSettings = useAuthStore().generalSettings;

const props = defineProps<{
  data: OrderRequestInterface;
  orderType: OrderType;
}>();

const type = props.orderType === OrderType.Stock ? '' : 'Stock';
const stockItems = ref(props.data.products || []);
const stockOrder = ref(props.data as OrderRequestInterface);

const shippingMethod = computed(() =>
  generalSettings?.orderSettings?.deliveryTypes.find((type) => type._id === stockOrder.value.shippingDetails.deliveryTypeId),
);

const persistedMoney = computed(() => (stockOrder.value as unknown as OrderInterface).money);
const orderCurrency = computed(
  () => parseNormalizedCurrency(persistedMoney.value?.currency ?? (stockOrder.value as { currency?: string }).currency) ?? 'RON',
);
const vatPercent = computed(() => Math.round((persistedMoney.value?.vatRate ?? DEFAULT_ORDER_VAT_RATE) * 100));

const payment = computed(() => {
  const subtotal = Number(stockOrder.value.subtotal.toFixed(2));
  const discountRate = stockOrder.value.discount?.value || 0;
  const fallbackMoney = calculateOrderMoney({
    subtotal,
    discountRate: discountRate / 100,
    shippingCost: stockOrder.value.shippingCost || 0,
  });
  const money = persistedMoney.value;
  const smallOrderCharge = stockOrder.value.smallOrderCost || 0;
  const total = Number(stockOrder.value.total?.toFixed(2));

  return {
    subtotal,
    discountRate,
    discountAmount: (money?.discountAmount ?? fallbackMoney.discountAmount).toFixed(2),
    handlingCharge: money?.smallOrderCharge ?? smallOrderCharge,
    shippingCost: money?.shippingCost ?? stockOrder.value.shippingCost ?? 0,
    taxRate: Math.round((money?.vatRate ?? fallbackMoney.vatRate) * 100),
    taxAmount: money?.vatAmount ?? fallbackMoney.vatAmount,
    stockOrderTotal: total,
  };
});
</script>

<template>
  <div v-if="stockItems.length > 0" class="flex flex-col gap-4">
    <OrderConfirmStackItemsHeader :order="data as unknown as OrderInterface" />
    <section class="flex flex-col gap-10 px-4 py-6 md:p-6 border border-border rounded-xl">
      <div v-if="lgAndLarger" class="flex flex-col lg:flex-row gap-2 lg:gap-4 justify-between self-stretch">
        <span class="text-sm font-semibold leading-6 text-foreground w-full max-w-[412px]">Product Details</span>
        <span class="text-sm font-semibold leading-6 text-foreground text-end min-w-[86px]">Unit Price</span>
        <span class="text-sm font-semibold leading-6 text-foreground text-end min-w-[86px]">Quantity</span>
        <span class="text-sm font-semibold leading-6 text-foreground text-end min-w-[86px]">Delivered</span>
        <span class="text-sm font-semibold leading-6 text-foreground text-end min-w-[86px]">Payment Status</span>
        <span class="text-sm font-semibold leading-6 text-foreground text-end min-w-[86px]">Tax (VAT {{ vatPercent }}%)</span>
        <span class="text-sm font-semibold leading-6 text-foreground text-end min-w-[86px]">Subtotal</span>
      </div>
      <div class="flex flex-col gap-6">
        <div
          v-for="item in stockItems"
          :key="'stock-' + item.id"
          class="flex flex-col lg:flex-row gap-2 lg:gap-4 justify-between self-stretch border-b last:border-b-0 lg:border-b-0"
        >
          <div class="flex gap-3 lg:mt-6 w-full lg:max-w-[412px]">
            <figure class="flex h-fit justify-center items-center rounded-lg border border-solid border-border">
              <ImageWithFallback
                :src="item.productEntity?.details?.ProductImage?.ProductImageSmall"
                alt="Product image"
                class="aspect-square max-h-[60px] min-w-[60px] lg:max-h-[72px] lg:w-[72px] rounded-lg"
              />
            </figure>
            <div class="flex flex-col w-full md:max-w-none lg:max-w-[328px]">
              <div class="flex flex-row gap-2">
                <span class="text-sm font-medium leading-6 text-muted-foreground">Item:</span>
                <div class="flex gap-5 justify-between">
                  <span class="text-sm font-medium leading-6 text-foreground max-w-[150px] md:max-w-[235px] lg:max-w-[328px] truncate">{{
                    resolveOrderLineIdentity(item).name || item.id
                  }}</span>
                  <span
                    v-if="item.discount.value"
                    class="justify-center px-2 my-auto text-xs font-semibold leading-5 text-red-500 bg-card rounded-3xl border border-red-500 border-solid"
                  >
                    {{ item.discount.value }} %
                  </span>
                </div>
              </div>
              <div v-if="resolveOrderLineIdentity(item).code" class="flex flex-row gap-2 text-sm font-medium leading-6 whitespace-nowrap">
                <span class="text-muted-foreground">Code:</span>
                <span class="text-ellipsis text-foreground w-full max-w-[150px] md:max-w-[235px] lg:max-w-[328px] truncate">
                  {{ resolveOrderLineIdentity(item).code }}
                </span>
              </div>
              <div
                v-if="resolveOrderLineIdentity(item).description"
                class="flex flex-row gap-2 text-sm font-medium leading-6 whitespace-nowrap"
              >
                <span class="text-muted-foreground">Description:</span>
                <span class="text-ellipsis text-foreground w-full max-w-[150px] md:max-w-[235px] lg:max-w-[328px] truncate">
                  {{ resolveOrderLineIdentity(item).description }}
                </span>
              </div>
              <div
                v-if="resolveOrderLineIdentity(item).manufacturer"
                class="flex flex-row gap-2 text-sm font-medium leading-6 whitespace-nowrap"
              >
                <span class="text-muted-foreground">Manufacturer:</span>
                <span class="truncate text-foreground max-w-[150px] md:max-w-[235px] lg:max-w-[328px]">{{
                  resolveOrderLineIdentity(item).manufacturer
                }}</span>
              </div>
            </div>
          </div>
          <template v-if="lgAndLarger">
            <div
              class="flex justify-center items-center flex-col text-sm min-w-[86px]"
              :class="item.discount.value ? 'justify-center self-stretch px-6 py-4 leading-5' : ''"
            >
              <p class="text-foreground">
                <span class="text-foreground" :class="item.discount.value ? 'line-through' : ''">
                  {{ formatMoney(item.initialUnitPrice, orderCurrency) }}
                </span>
              </p>
              <p v-if="item.discount.value" class="mt-1 text-red-500">
                <span class="text-red-500">{{ formatMoney(item.unitPriceAfterDiscounts, orderCurrency) }}</span>
              </p>
            </div>
            <div class="flex justify-center items-center flex-col text-sm min-w-[86px]">
              <p>{{ item.stock }}</p>
            </div>
            <div class="flex justify-center items-center text-sm min-w-[86px]">
              <p class="text-muted-foreground">Not available</p>
            </div>
            <div class="flex justify-center items-center text-sm min-w-[86px]">
              <span class="flex shrink-0 self-stretch my-auto w-3 h-3 rounded-full bg-emerald-500 mr-1" aria-hidden="true" />
              <p>Paid</p>
            </div>
            <div class="flex justify-center items-end flex-col text-sm min-w-[86px]">
              <p>
                {{
                  formatMoney(
                    toPersistedOrderLineMoneyView(item, persistedMoney?.vatRate ?? DEFAULT_ORDER_VAT_RATE).vatTotal,
                    orderCurrency,
                  )
                }}
              </p>
            </div>
            <div class="flex justify-center flex-col text-sm min-w-[86px] text-end">
              <p>
                {{
                  formatMoney(
                    toPersistedOrderLineMoneyView(item, persistedMoney?.vatRate ?? DEFAULT_ORDER_VAT_RATE).subtotal,
                    orderCurrency,
                  )
                }}
              </p>
            </div>
          </template>
          <template v-else>
            <section class="flex flex-col self-stretch pb-2 max-w-2xl text-sm">
              <article class="flex gap-5 justify-between w-full max-md:flex-wrap max-md:max-w-full">
                <p class="my-auto leading-6 text-foreground">Unit Price</p>
                <section class="flex flex-col leading-[143%]">
                  <p class="text-foreground line-through">
                    <span class="leading-5">{{ formatMoney(item.initialUnitPrice, orderCurrency) }}</span>
                  </p>
                  <p v-if="item.discount.value" class="font-medium text-red-500">
                    <span>{{ formatMoney(item.unitPriceAfterDiscounts, orderCurrency) }}</span>
                  </p>
                </section>
              </article>
              <article
                class="flex gap-5 justify-between mt-1 w-full leading-6 whitespace-nowrap text-foreground max-md:flex-wrap max-md:max-w-full"
              >
                <p>Quantity</p>
                <p>{{ item.stock }}</p>
              </article>
              <article
                class="flex gap-5 justify-between mt-1 w-full leading-6 whitespace-nowrap text-foreground max-md:flex-wrap max-md:max-w-full"
              >
                <p>Delivered</p>
                <p class="text-muted-foreground">Not available</p>
              </article>
              <article
                v-if="orderType === OrderType.Back"
                class="flex gap-5 justify-between mt-1 w-full leading-6 whitespace-nowrap text-foreground max-md:flex-wrap max-md:max-w-full"
              >
                <p>Payment Status</p>
                <p class="flex gap-1">
                  <span class="flex shrink-0 self-stretch my-auto w-3 h-3 rounded-full bg-emerald-500 mr-1" aria-hidden="true" />
                  Paid
                </p>
              </article>
              <article class="flex gap-5 justify-between mt-1 w-full leading-6 text-foreground max-md:flex-wrap max-md:max-w-full">
                <p>Tax (VAT {{ vatPercent }}%)</p>
                <p>
                  {{
                    formatMoney(
                      toPersistedOrderLineMoneyView(item, persistedMoney?.vatRate ?? DEFAULT_ORDER_VAT_RATE).vatTotal,
                      orderCurrency,
                    )
                  }}
                </p>
              </article>
              <article
                class="flex gap-5 justify-between mt-1 w-full leading-6 whitespace-nowrap text-foreground max-md:flex-wrap max-md:max-w-full"
              >
                <p>Subtotal</p>
                <p>
                  {{
                    formatMoney(
                      toPersistedOrderLineMoneyView(item, persistedMoney?.vatRate ?? DEFAULT_ORDER_VAT_RATE).subtotal,
                      orderCurrency,
                    )
                  }}
                </p>
              </article>
            </section>
          </template>
        </div>
      </div>
      <div v-if="orderType === OrderType.Mixed">
        <UiSeparator class="bg-accent" />
        <div class="flex flex-col gap-4 w-full">
          <header class="w-full text-sm font-semibold leading-6 text-foreground">
            {{ type + ' Order Payment Summary' }}
          </header>
          <section class="flex flex-col gap-2">
            <div class="flex gap-2 justify-between w-full text-sm font-medium leading-6">
              <div class="text-muted-foreground">Subtotal</div>
              <div class="text-foreground">{{ formatMoney(payment.subtotal, orderCurrency) }}</div>
            </div>
            <div v-if="payment.discountAmount" class="flex gap-2 justify-between w-full text-sm leading-6">
              <div class="flex gap-5 justify-between whitespace-nowrap">
                <div class="font-medium text-muted-foreground">Discount</div>
                <div class="text-foreground">{{ payment.discountRate.toFixed(2) }}%</div>
              </div>
              <div class="font-medium text-foreground">{{ formatMoney(payment.discountAmount, orderCurrency) }}</div>
            </div>
            <div class="flex gap-5 text-sm leading-6">
              <div class="flex flex-col md:flex-row justify-between md:justify-start w-full gap-2 font-medium text-muted-foreground">
                <div class="flex gap-2">
                  Handling Charge
                  <InfoIcon class="shrink-0 my-auto w-4 aspect-square text-muted-foreground" />
                </div>
                <div>Small order charge</div>
              </div>
              <div class="flex justify-end text-foreground font-medium min-w-12 w-full">
                {{ formatMoney(payment.handlingCharge, orderCurrency) }}
              </div>
            </div>
            <div class="flex gap-5 text-sm leading-6">
              <div class="flex flex-col md:flex-row justify-between md:justify-start w-full gap-2 font-medium text-muted-foreground">
                <div class="flex gap-2">
                  Shipping
                  <InfoIcon class="shrink-0 my-auto w-4 aspect-square text-muted-foreground" />
                </div>
                <div>{{ shippingMethod?.title }}</div>
              </div>
              <div class="flex justify-end text-foreground font-medium min-w-12 w-full">
                {{ formatMoney(payment.shippingCost, orderCurrency) }}
              </div>
            </div>
            <div class="flex gap-2 justify-between w-full text-sm leading-6">
              <div class="flex gap-5 justify-between whitespace-nowrap">
                <div class="flex gap-2 font-medium text-muted-foreground">
                  <div>Tax:</div>
                  <InfoIcon class="shrink-0 my-auto w-4 aspect-square text-muted-foreground" />
                </div>
                <div class="text-foreground">({{ payment.taxRate }}%)</div>
              </div>
              <div class="font-medium text-foreground">{{ formatMoney(payment.taxAmount, orderCurrency) }}</div>
            </div>
            <UiSeparator class="bg-accent" />
            <div class="flex gap-2 justify-between mt-2 w-full text-foreground">
              <div class="text-xl leading-9">
                {{ type + ' Order Total' }}
              </div>
              <div class="text-2xl font-semibold leading-9">{{ formatMoney(payment.stockOrderTotal, orderCurrency) }}</div>
            </div>
          </section>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped></style>
