<template>
  <div data-testid="operator-inventory-page" class="w-[1488px] max-w-full p-4 mx-auto md:py-6 2xl:px-6">
    <DashboardBreadcrumbs title="Inventory" section="Inventory" section-to="/dashboard/operator/inventory">
      <UiButton
        v-if="!isLoading && !errorMessage"
        variant="outline"
        size="sm"
        data-testid="operator-inventory-refresh"
        :disabled="isRefreshing"
        @click="loadInventory({ silent: true })"
      >
        {{ isRefreshing ? 'Refreshing…' : 'Refresh stock' }}
      </UiButton>
    </DashboardBreadcrumbs>

    <div
      v-if="isLoading"
      data-testid="operator-inventory-loading"
      role="status"
      aria-live="polite"
      aria-busy="true"
      class="rounded-xl border border-border bg-card p-6 space-y-3"
    >
      <p class="text-sm text-muted-foreground">Loading stock levels…</p>
      <UiSkeleton v-for="row in 4" :key="row" class="h-10 w-full rounded-lg" />
    </div>

    <div
      v-else-if="errorMessage"
      data-testid="operator-inventory-error"
      role="alert"
      class="rounded-xl border border-border bg-card p-6 flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div>
        <p class="text-sm font-medium text-foreground">Stock levels could not be loaded.</p>
        <p class="text-xs text-muted-foreground mt-1">{{ errorMessage }}</p>
      </div>
      <UiButton variant="outline" data-testid="operator-inventory-retry" @click="loadInventory()">Try again</UiButton>
    </div>

    <template v-else>
      <OperatorInventoryAdjustmentForm
        v-if="canWriteInventory"
        ref="adjustmentFormRef"
        v-model:selected-product-id="selectedProductId"
        :rows="rows"
        @adjusted="handleAdjusted"
        @refresh-requested="loadInventory({ silent: true })"
      />

      <div
        v-if="refreshErrorMessage"
        data-testid="operator-inventory-refresh-error"
        role="alert"
        class="mb-4 rounded-lg border border-border bg-card p-3 flex items-center justify-between gap-3 text-xs text-muted-foreground"
      >
        <span>{{ refreshErrorMessage }}</span>
        <UiButton variant="outline" size="xs" @click="loadInventory({ silent: true })">Retry refresh</UiButton>
      </div>

      <div data-testid="operator-inventory-table" class="rounded-xl border border-border bg-card overflow-x-auto">
        <UiTable>
          <UiTableHeader>
            <UiTableRow>
              <UiTableHead>ID</UiTableHead>
              <UiTableHead>SKU</UiTableHead>
              <UiTableHead>Product</UiTableHead>
              <UiTableHead class="text-right">On hand</UiTableHead>
              <UiTableHead class="text-right">Held</UiTableHead>
              <UiTableHead class="text-right">Available</UiTableHead>
              <UiTableHead v-if="canWriteInventory" class="text-right">Action</UiTableHead>
            </UiTableRow>
          </UiTableHeader>
          <UiTableBody>
            <UiTableEmpty v-if="!rows.length" :colspan="canWriteInventory ? 7 : 6">No catalog products found.</UiTableEmpty>
            <UiTableRow v-for="row in rows" :key="row.productId" :data-testid="`operator-inventory-row-${row.productId}`">
              <UiTableCell>{{ row.productId }}</UiTableCell>
              <UiTableCell>{{ row.sku }}</UiTableCell>
              <UiTableCell>{{ row.name }}</UiTableCell>
              <UiTableCell :data-testid="`operator-inventory-on-hand-${row.productId}`" class="text-right">
                <span class="tabular-nums">{{ row.state === 'tracked' ? row.onHand : 'Untracked' }}</span>
              </UiTableCell>
              <UiTableCell :data-testid="`operator-inventory-held-${row.productId}`" class="text-right">
                <span class="tabular-nums">{{ row.state === 'tracked' ? row.effectiveHeld : '—' }}</span>
              </UiTableCell>
              <UiTableCell :data-testid="`operator-inventory-available-${row.productId}`" class="text-right">
                <span class="tabular-nums">{{ row.state === 'tracked' ? row.available : 'Untracked' }}</span>
              </UiTableCell>
              <UiTableCell v-if="canWriteInventory" class="text-right">
                <UiButton
                  type="button"
                  variant="outline"
                  size="xs"
                  :data-testid="`operator-inventory-select-${row.productId}`"
                  @click="selectProductForAdjustment(row.productId)"
                >
                  Adjust
                </UiButton>
              </UiTableCell>
            </UiTableRow>
          </UiTableBody>
        </UiTable>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { toast } from '~/components/ui/toast';
import { fetchOperatorInventory } from '~/composables/api/operator';
import { useOperatorPermissions } from '~/composables/useOperatorPermissions';
import { useAuthStore } from '~/store/authStore';
import type { OperatorInventoryRow, OperatorStockAdjustmentResponse } from '~~/types/inventory';

usePageSeo({ title: 'Inventory', robots: 'noindex,nofollow' });

definePageMeta({
  middleware: 'auth',
  layout: 'dashboard',
});

const authStore = useAuthStore();
const { operatorPermissions, syncOperatorPermissions } = useOperatorPermissions();
const canWriteInventory = computed(() => operatorPermissions.value.includes('inventory:write'));

const rows = ref<OperatorInventoryRow[]>([]);
const isLoading = ref(true);
const isRefreshing = ref(false);
const errorMessage = ref<string | null>(null);
const refreshErrorMessage = ref<string | null>(null);
const selectedProductId = ref('');
const adjustmentFormRef = ref<{ focusQuantity?: () => void } | null>(null);

const loadInventory = async ({ silent = false } = {}) => {
  if (silent) {
    isRefreshing.value = true;
    refreshErrorMessage.value = null;
  } else {
    isLoading.value = true;
    errorMessage.value = null;
  }

  try {
    const response = await fetchOperatorInventory();
    rows.value = response.data ?? [];
    refreshErrorMessage.value = null;
  } catch (error) {
    const status =
      (error as { statusCode?: number; response?: { status?: number } })?.statusCode ??
      (error as { response?: { status?: number } })?.response?.status;
    if (status === 403) {
      rows.value = [];
      toast({ title: 'Access restricted', description: 'Your account cannot open that page, so we brought you back home.' });
      await navigateTo('/');
      return;
    }

    if (silent) {
      refreshErrorMessage.value = 'Stock view could not be refreshed. Check your connection and try again.';
    } else {
      rows.value = [];
      errorMessage.value = 'Check your connection and try again.';
    }
  } finally {
    if (silent) {
      isRefreshing.value = false;
    } else {
      isLoading.value = false;
    }
  }
};

const handleAdjusted = async (_result: OperatorStockAdjustmentResponse['data']) => {
  await loadInventory({ silent: true });
};

const selectProductForAdjustment = (productId: string) => {
  selectedProductId.value = productId;
  nextTick(() => {
    adjustmentFormRef.value?.focusQuantity?.();
  });
};

onMounted(() => {
  void syncOperatorPermissions(authStore.getToken());
  void loadInventory();
});
</script>
