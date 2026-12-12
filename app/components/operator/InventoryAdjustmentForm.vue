<template>
  <section
    ref="sectionEl"
    data-testid="operator-adjustment-panel"
    aria-labelledby="operator-adjustment-heading"
    class="mb-6 rounded-xl border border-border bg-card p-4 md:p-6"
  >
    <div class="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h2 id="operator-adjustment-heading" class="text-base font-semibold text-foreground">Stock receipt &amp; correction</h2>
        <p class="text-xs text-muted-foreground mt-0.5">
          Receipts increase on-hand stock; corrections deduct unheld units with a durable audit entry.
        </p>
      </div>
      <span v-if="selectedRow" data-testid="operator-adjustment-selected-summary" class="text-xs text-muted-foreground tabular-nums">
        {{ selectedRow.sku }} ·
        <template v-if="selectedRow.state === 'tracked'">
          On hand {{ selectedRow.onHand }} · Held {{ selectedRow.effectiveHeld }} · Available {{ selectedRow.available }}
        </template>
        <template v-else>Untracked (on hand 0)</template>
      </span>
    </div>

    <form class="mt-4 space-y-4" novalidate @submit.prevent="handleSubmit">
      <div class="grid grid-cols-1 gap-4 md:grid-cols-12">
        <div class="space-y-1.5 md:col-span-5">
          <UiLabel id="operator-adjustment-product-label" for="operator-adjustment-product">Product</UiLabel>
          <UiSelect :model-value="selectedProductId" @update:model-value="onSelectProduct">
            <UiSelectTrigger
              id="operator-adjustment-product"
              data-testid="operator-adjustment-product"
              aria-labelledby="operator-adjustment-product-label"
              :aria-invalid="Boolean(fieldErrors.productId)"
              class="min-h-11 w-full"
            >
              <UiSelectValue placeholder="Select a catalog product" />
            </UiSelectTrigger>
            <UiSelectContent>
              <UiSelectItem
                v-for="row in rows"
                :key="row.productId"
                :value="row.productId"
                :data-testid="`operator-adjustment-option-${row.productId}`"
              >
                {{ row.sku }} — {{ row.name }} ({{ row.state === 'tracked' ? `${row.available} avail` : 'Untracked' }})
              </UiSelectItem>
            </UiSelectContent>
          </UiSelect>
          <p
            v-if="fieldErrors.productId"
            data-testid="operator-adjustment-product-error"
            role="alert"
            class="text-xs text-destructive-text"
          >
            {{ fieldErrors.productId }}
          </p>
        </div>

        <div class="space-y-1.5 md:col-span-4">
          <UiLabel id="operator-adjustment-type-label">Adjustment type</UiLabel>
          <div role="group" aria-labelledby="operator-adjustment-type-label" class="grid grid-cols-2 gap-2">
            <UiButton
              type="button"
              size="card-compact"
              :variant="mode === 'receipt' ? 'option-selected' : 'option'"
              :aria-pressed="mode === 'receipt'"
              data-testid="operator-adjustment-mode-receipt"
              class="min-h-11 w-full"
              @click="mode = 'receipt'"
            >
              Receive (+)
            </UiButton>
            <UiButton
              type="button"
              size="card-compact"
              :variant="mode === 'correction' ? 'option-selected' : 'option'"
              :aria-pressed="mode === 'correction'"
              data-testid="operator-adjustment-mode-correction"
              class="min-h-11 w-full"
              @click="mode = 'correction'"
            >
              Correction (-)
            </UiButton>
          </div>
        </div>

        <div class="space-y-1.5 md:col-span-3">
          <UiLabel for="operator-adjustment-quantity">Quantity</UiLabel>
          <UiInput
            id="operator-adjustment-quantity"
            ref="quantityInputRef"
            v-model="quantityInput"
            data-testid="operator-adjustment-quantity"
            type="number"
            min="1"
            step="1"
            inputmode="numeric"
            placeholder="e.g. 25"
            :aria-invalid="Boolean(fieldErrors.quantity)"
            :aria-describedby="fieldErrors.quantity ? 'operator-adjustment-quantity-error' : undefined"
            class="min-h-11 w-full"
          />
          <p
            v-if="fieldErrors.quantity"
            id="operator-adjustment-quantity-error"
            data-testid="operator-adjustment-quantity-error"
            role="alert"
            class="text-xs text-destructive-text"
          >
            {{ fieldErrors.quantity }}
          </p>
        </div>

        <div class="space-y-1.5 md:col-span-9">
          <UiLabel for="operator-adjustment-reason">Reason</UiLabel>
          <UiInput
            id="operator-adjustment-reason"
            v-model="reasonInput"
            data-testid="operator-adjustment-reason"
            type="text"
            maxlength="200"
            placeholder="e.g. Supplier delivery PO-402 or cycle count correction"
            :aria-invalid="Boolean(fieldErrors.reason)"
            :aria-describedby="fieldErrors.reason ? 'operator-adjustment-reason-error' : undefined"
            class="min-h-11 w-full"
          />
          <p
            v-if="fieldErrors.reason"
            id="operator-adjustment-reason-error"
            data-testid="operator-adjustment-reason-error"
            role="alert"
            class="text-xs text-destructive-text"
          >
            {{ fieldErrors.reason }}
          </p>
        </div>

        <div class="flex items-end md:col-span-3">
          <UiButton
            type="submit"
            data-testid="operator-adjustment-submit"
            :disabled="isSubmitting"
            :aria-busy="isSubmitting"
            class="min-h-11 w-full"
          >
            {{ submitLabel }}
          </UiButton>
        </div>
      </div>

      <p v-if="projectedBalanceText" data-testid="operator-adjustment-preview" class="text-xs text-muted-foreground tabular-nums">
        {{ projectedBalanceText }}
      </p>
    </form>

    <div
      v-if="submissionError"
      data-testid="operator-adjustment-error"
      role="alert"
      class="mt-4 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground"
    >
      <p class="font-medium text-destructive-text">{{ submissionError.title }}</p>
      <p class="mt-0.5 text-xs text-muted-foreground">{{ submissionError.detail }}</p>
    </div>

    <div
      v-if="lastSuccess"
      data-testid="operator-adjustment-success"
      role="status"
      aria-live="polite"
      class="mt-4 rounded-lg border border-success/40 bg-success/10 p-3 text-sm text-foreground"
    >
      <p class="font-medium">
        {{ lastSuccess.outcome === 'replayed' ? 'Adjustment already recorded (replay safe)' : 'Stock updated' }}: {{ lastSuccess.sku }}
        {{ lastSuccess.movement.delta > 0 ? `+${lastSuccess.movement.delta}` : lastSuccess.movement.delta }} ({{
          lastSuccess.movement.onHandBefore
        }}
        → {{ lastSuccess.movement.onHandAfter }} on hand)
      </p>
      <p class="mt-0.5 text-xs text-muted-foreground">
        Reason: {{ lastSuccess.movement.reason }} · Operation {{ lastSuccess.movement.id }}
      </p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { submitOperatorStockAdjustment } from '~/composables/api/operator';
import type { InventoryMovement, InventoryMovementKind, OperatorInventoryRow, OperatorStockAdjustmentResponse } from '~~/types/inventory';

const MAX_QUANTITY = 2_147_483_647;
const REASON_MIN = 3;
const REASON_MAX = 200;

const props = defineProps<{
  rows: readonly OperatorInventoryRow[];
  selectedProductId: string;
}>();

const emit = defineEmits<{
  'update:selectedProductId': [productId: string];
  adjusted: [data: OperatorStockAdjustmentResponse['data']];
  refreshRequested: [];
}>();

const sectionEl = ref<HTMLElement | null>(null);
const quantityInputRef = ref<{ el?: HTMLInputElement | null } | null>(null);

const mode = ref<InventoryMovementKind>('receipt');
const quantityInput = ref<string | number>('');
const reasonInput = ref('');
const isSubmitting = ref(false);
const fieldErrors = ref<{ productId?: string; quantity?: string; reason?: string }>({});
const submissionError = ref<{ title: string; detail: string; retryable: boolean } | null>(null);
const lastSuccess = ref<{
  outcome: 'applied' | 'replayed';
  movement: InventoryMovement;
  sku: string;
} | null>(null);

type PendingAttempt = { key: string; signature: string };
const pendingAttempt = ref<PendingAttempt | null>(null);

const selectedRow = computed(() => props.rows.find((row) => row.productId === props.selectedProductId) ?? null);

const parseQuantity = (raw: string | number): number | null => {
  const text = typeof raw === 'number' ? (Number.isFinite(raw) ? String(raw) : '') : String(raw).trim();
  if (!/^\d+$/.test(text)) return null;
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_QUANTITY) return null;
  return parsed;
};

const currentSignature = computed(() => {
  const qty = parseQuantity(quantityInput.value);
  if (!props.selectedProductId || qty === null) return null;
  const delta = mode.value === 'receipt' ? qty : -qty;
  return `${props.selectedProductId}:${delta}:${reasonInput.value.trim()}`;
});

const canRetryPendingAttempt = computed(() =>
  Boolean(pendingAttempt.value && currentSignature.value && pendingAttempt.value.signature === currentSignature.value),
);

const submitLabel = computed(() => {
  if (isSubmitting.value) return 'Saving adjustment…';
  if (canRetryPendingAttempt.value && submissionError.value?.retryable) return 'Retry adjustment';
  return mode.value === 'receipt' ? 'Record receipt' : 'Record correction';
});

const projectedBalanceText = computed(() => {
  if (!selectedRow.value) return '';
  const qty = parseQuantity(quantityInput.value);
  if (qty === null) return '';

  const currentOnHand = selectedRow.value.state === 'tracked' ? selectedRow.value.onHand : 0;
  const currentHeld = selectedRow.value.state === 'tracked' ? selectedRow.value.effectiveHeld : 0;
  const delta = mode.value === 'receipt' ? qty : -qty;
  const nextOnHand = currentOnHand + delta;
  const nextAvailable = Math.max(0, nextOnHand - currentHeld);

  return `Projected balance for ${selectedRow.value.sku}: On hand ${currentOnHand} → ${nextOnHand}, Available ${nextAvailable} (Held ${currentHeld}).`;
});

const createIdempotencyKey = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? `adj-${crypto.randomUUID()}`
    : `adj-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const onSelectProduct = (value: unknown) => {
  emit('update:selectedProductId', typeof value === 'string' ? value : String(value ?? ''));
};

watch([() => props.selectedProductId, mode, quantityInput, reasonInput], () => {
  fieldErrors.value = {};
  if (pendingAttempt.value && pendingAttempt.value.signature !== currentSignature.value) {
    pendingAttempt.value = null;
    submissionError.value = null;
  }
});

const readApiError = (error: unknown) => {
  const err = error as {
    statusCode?: number;
    statusMessage?: string;
    message?: string;
    data?: Record<string, unknown>;
    response?: { status?: number; _data?: Record<string, unknown> };
  };
  const status = err?.statusCode ?? err?.response?.status ?? (typeof err?.data?.statusCode === 'number' ? err.data.statusCode : undefined);
  const body = err?.data ?? err?.response?._data ?? {};
  const details = body && typeof body.data === 'object' && body.data ? (body.data as Record<string, unknown>) : body;
  const serverMessage =
    (typeof body.statusMessage === 'string' && body.statusMessage) ||
    (typeof body.message === 'string' && body.message) ||
    (typeof err?.statusMessage === 'string' && err.statusMessage) ||
    '';
  const code = typeof details?.code === 'string' ? details.code : undefined;
  return { status, serverMessage, code, details };
};

const handleSubmit = async () => {
  if (isSubmitting.value) return;

  const errors: { productId?: string; quantity?: string; reason?: string } = {};
  const qty = parseQuantity(quantityInput.value);
  const reason = reasonInput.value.trim();

  if (!props.selectedProductId) {
    errors.productId = 'Select a catalog product.';
  }
  if (qty === null) {
    errors.quantity = 'Enter a whole number of 1 or more.';
  }
  if (reason.length < REASON_MIN || reason.length > REASON_MAX || !/[\p{L}\p{N}]/u.test(reason)) {
    errors.reason = `Enter a meaningful reason (${REASON_MIN}–${REASON_MAX} characters).`;
  }

  fieldErrors.value = errors;
  if (Object.keys(errors).length > 0 || qty === null) {
    return;
  }

  const delta = mode.value === 'receipt' ? qty : -qty;
  const signature = `${props.selectedProductId}:${delta}:${reason}`;
  const idempotencyKey =
    pendingAttempt.value && pendingAttempt.value.signature === signature ? pendingAttempt.value.key : createIdempotencyKey();

  pendingAttempt.value = { key: idempotencyKey, signature };
  submissionError.value = null;
  isSubmitting.value = true;

  try {
    const response = await submitOperatorStockAdjustment({
      productId: props.selectedProductId,
      delta,
      reason,
      idempotencyKey,
    });
    const sku = selectedRow.value?.sku ?? response.data.movement.productId;
    pendingAttempt.value = null;
    lastSuccess.value = {
      outcome: response.data.outcome,
      movement: response.data.movement,
      sku,
    };
    quantityInput.value = '';
    reasonInput.value = '';
    emit('adjusted', response.data);
  } catch (error) {
    const { status, serverMessage, code } = readApiError(error);

    if (status === 400) {
      pendingAttempt.value = null;
      submissionError.value = {
        title: 'Invalid stock adjustment',
        detail: serverMessage || 'Check the selected product, whole-number quantity, and reason.',
        retryable: false,
      };
      return;
    }

    if (status === 403) {
      pendingAttempt.value = null;
      submissionError.value = {
        title: 'Permission required',
        detail: 'Your operator account does not have permission to adjust stock.',
        retryable: false,
      };
      return;
    }

    if (status === 409) {
      pendingAttempt.value = null;
      const isKeyConflict = code === 'idempotency_conflict';
      submissionError.value = {
        title: isKeyConflict ? 'Adjustment key conflict' : 'Adjustment rejected',
        detail: serverMessage || 'This adjustment could not be applied against current stock.',
        retryable: false,
      };
      emit('refreshRequested');
      return;
    }

    submissionError.value = {
      title: 'Adjustment could not be confirmed',
      detail: 'Retry with the same parameters to safely recover without duplicating the stock change.',
      retryable: true,
    };
  } finally {
    isSubmitting.value = false;
  }
};

const focusQuantity = () => {
  sectionEl.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  quantityInputRef.value?.el?.focus();
};

defineExpose({ focusQuantity });
</script>
