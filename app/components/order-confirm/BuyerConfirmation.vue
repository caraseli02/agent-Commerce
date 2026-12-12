<script setup lang="ts">
import { ArrowLeft, LayoutDashboard, MapPin, PackageOpenIcon, ShoppingCart, TruckIcon, Undo2Icon } from '@lucide/vue';
import { computed, onMounted, ref, watch } from 'vue';
import { statusColors } from '~/components/client-table/order/options';
import { normalizeOrderConfirmationOrderId, useOrderConfirmation } from '~/composables/useOrderConfirmation';
import { formatReviewerDateTime } from '~~/helpers/reviewer-dates';
import { OrderStatus } from '~~/types';

interface BuyerConfirmationRouteProps {
  orderId?: string | string[];
  isNew?: boolean;
}

const props = withDefaults(defineProps<BuyerConfirmationRouteProps>(), {
  orderId: '',
  isNew: false,
});

const normalizedOrderId = computed(() => normalizeOrderConfirmationOrderId(props.orderId));
const {
  orderResponse,
  stockOrder,
  backOrder,
  customerDetails,
  addresses,
  notes,
  date,
  shippingMethod,
  hasMixedItems,
  paymentSummary,
  paymentMethod,
  paymentMethodRecord,
  showCompanyDetails,
  showStockOrder,
  showBackOrder,
  resolvedOrderTypeValue,
  fulfillmentSummary,
  getOrderTypeValueByOrder,
  loadOrderConfirmation,
  downloadDocument,
} = useOrderConfirmation(normalizedOrderId);

const currentOrder = computed(() => orderResponse.value.data?.order ?? null);
const fulfillmentStatusColor = computed(() => {
  const status = currentOrder.value?.status ?? OrderStatus.Pending;
  return statusColors[status as keyof typeof statusColors] ?? 'bg-muted-foreground';
});
const showTrackingDialog = ref(false);
const shippingMethodLabel = computed(() => shippingMethod.value?.service?.courierName);

watch(normalizedOrderId, () => {
  void loadOrderConfirmation();
});

onMounted(() => {
  void loadOrderConfirmation();
});
</script>

<template>
  <div class="container flex flex-col gap-6 p-4 py-6 lg:px-6">
    <OrderConfirmThankYou
      v-if="props.isNew"
      :order-id="orderResponse.data?.order?.shortId || ''"
      :email="customerDetails.email"
      :shipping-method="shippingMethodLabel || ''"
      :pickup-date="stockOrder?.shippingDetails?.statusTracking?.estimatedPickUpDate"
    />
    <section class="w-full flex justify-between">
      <NuxtLink v-if="false" class="w-fit" to="/dashboard/client?tab=orders">
        <UiButton class="gap-2" variant="secondary">
          <ArrowLeft class="w-4 h-4 stroke-2" />
          Back
        </UiButton>
      </NuxtLink>
      <NuxtLink v-if="true" to="/">
        <UiButton class="gap-2">
          <ShoppingCart class="w-4 h-4 stroke-2" />
          Continue Shopping
        </UiButton>
      </NuxtLink>
      <NuxtLink to="/dashboard/client?tab=home">
        <UiButton class="gap-2" variant="secondary">
          <LayoutDashboard class="w-4 h-4 stroke-2" />
          Dashboard
        </UiButton>
      </NuxtLink>
    </section>
    <section class="px-4 py-6 md:p-6 flex flex-col gap-10 font-Poppins shadow-s rounded-xl">
      <OrderConfirmHeader
        :order-id="orderResponse.data?.order?.shortId || ''"
        :order-type="getOrderTypeValueByOrder() ?? { value: resolvedOrderTypeValue, label: 'Unknown', badge: { bg: '', text: '' } }"
        :date="date"
        :shipping-method="shippingMethodLabel || ''"
        :pickup-date="stockOrder?.shippingDetails?.statusTracking?.estimatedPickUpDate"
        :payment-method="paymentMethodRecord"
        :on-download-document="downloadDocument"
      />
      <section
        v-if="currentOrder"
        data-testid="buyer-fulfillment-summary"
        class="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-muted p-4 text-sm"
      >
        <div class="flex flex-wrap items-center gap-4 md:gap-6">
          <div class="flex items-center gap-2">
            <span class="text-muted-foreground">Fulfillment Status:</span>
            <OrderConfirmStatusDisplay :status-color="fulfillmentStatusColor" :status-text="currentOrder.status" />
          </div>
          <div v-if="fulfillmentSummary?.trackingProvider" class="flex items-center gap-2">
            <span class="text-muted-foreground">Carrier:</span>
            <span class="font-medium text-foreground">{{ fulfillmentSummary.trackingProvider }}</span>
          </div>
          <div v-if="fulfillmentSummary?.trackingNumber" class="flex items-center gap-2">
            <span class="text-muted-foreground">Tracking:</span>
            <span data-testid="buyer-tracking-number" class="font-medium text-foreground">{{ fulfillmentSummary.trackingNumber }}</span>
            <CopyClipboard :text="fulfillmentSummary.trackingNumber" label="Copy tracking number" />
          </div>
          <div v-if="fulfillmentSummary?.shipmentReference" class="flex items-center gap-2">
            <span class="text-muted-foreground">Shipment Ref:</span>
            <span class="font-medium text-foreground">{{ fulfillmentSummary.shipmentReference }}</span>
          </div>
          <div v-if="fulfillmentSummary?.updatedAt" class="flex items-center gap-2">
            <span class="text-muted-foreground">Updated:</span>
            <span class="text-foreground">{{ formatReviewerDateTime(fulfillmentSummary.updatedAt) }}</span>
          </div>
        </div>
        <UiButton size="xs" variant="outline" @click="showTrackingDialog = true">
          <span class="inline-flex items-center gap-2">
            <MapPin class="h-4 w-4" aria-hidden="true" />
            Track Order
          </span>
        </UiButton>
      </section>
      <LazyOrderConfirmTrackingDialog v-if="currentOrder" v-model="showTrackingDialog" :order="currentOrder" />
      <OrderConfirmDetails
        v-if="paymentMethod"
        :customer-details="customerDetails"
        :payment-method="paymentMethod"
        :has-mixed-items="hasMixedItems"
      />
      <UiSeparator class="bg-muted" />
      <OrderConfirmAddress v-if="addresses" :shipping-address="addresses.shippingAddress" :billing-address="addresses.billingAddress" />
      <OrderConfirmStackItems v-if="stockOrder && showStockOrder" :data="stockOrder" :order-type="resolvedOrderTypeValue" />
      <OrderConfirmBackItems v-if="backOrder && showBackOrder" :data="backOrder" :order-type="resolvedOrderTypeValue" />
      <section class="flex flex-col lg:flex-row gap-9">
        <div class="flex flex-col order-3 lg:order-1 w-full self-stretch text-sm leading-6 text-foreground">
          <h2 class="w-full font-semibold max-md:max-w-full">Customer Notes</h2>
          <UiTextarea
            disabled
            :placeholder="notes[0] && notes[0].message ? notes[0].message : 'No message provided'"
            class="min-h-[204px] justify-center mt-4 max-md:max-w-full"
          />
        </div>
        <OrderConfirmPaySummary v-if="paymentSummary" :order-pay-sum="paymentSummary" />
      </section>
      <div v-if="showCompanyDetails" class="flex flex-wrap md:flex-nowrap justify-between gap-12 md:gap-2">
        <OrderConfirmCompanyDetails />
        <OrderConfirmBankDetails />
      </div>
      <UiSeparator class="bg-muted" />
      <div v-if="paymentSummary" class="flex flex-col gap-6">
        <h4 class="font-semibold text-sm">Need Help?</h4>
        <section class="flex gap-6 flex-wrap">
          <UiButton size="xs" class="gap-2 px-0" variant="link">
            <TruckIcon class="w-5 h-5 stroke-1.5" />
            Delivery Info
          </UiButton>
          <UiButton size="xs" class="gap-2 px-0" variant="link">
            <Undo2Icon class="w-5 h-5 stroke-1.5" />
            Returns
          </UiButton>
          <UiButton size="xs" class="gap-2 px-0" variant="link">
            <PackageOpenIcon class="w-5 h-5 stroke-1.5" />
            Order Issues
          </UiButton>
        </section>
      </div>
    </section>
  </div>
</template>
