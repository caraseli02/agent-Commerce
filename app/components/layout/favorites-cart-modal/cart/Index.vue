<template>
  <div class="flex flex-col flex-1 max-w-full h-full">
    <div v-if="cartReadPending" class="flex flex-1 items-center justify-center px-4 py-10" aria-busy="true" aria-live="polite">
      <div class="h-10 w-48 rounded-lg bg-foreground/[0.07] animate-pulse motion-reduce:animate-none" />
      <span class="sr-only">Loading cart…</span>
    </div>

    <div v-else-if="cartReadError" class="flex flex-1 items-center px-4 py-6">
      <EmptyState v-bind="cartErrorPreset" class="w-full" @primary-click="refreshCartRead()" />
    </div>

    <template v-else>
      <div v-if="hasItems" class="flex-1 h-full overflow-y-auto overscroll-contain scrollbar-thin max-h-vh px-4 py-4 md:px-6">
        <div class="grid grid-cols-1 gap-4">
          <CartProductItem v-for="item in items" :key="item.id" :product="item" @delete-product="deleteProduct" />
        </div>
      </div>
      <div v-else class="flex flex-1 items-center px-4 py-6">
        <EmptyState v-bind="cartEmptyPreset" class="w-full" @primary-click="$emit('close')" />
      </div>
      <div class="border-t border-border bg-card px-4 pt-4 pb-6 md:p-6">
        <div
          v-if="hasItems"
          class="flex items-baseline justify-between leading-[1.25] font-semibold tabular-nums mb-4 md:text-xl md:leading-[1.2] md:mb-5"
        >
          <div>Subtotal</div>
          <div class="text-right">{{ formatMoney(getCartSubtotal, STOREFRONT_CURRENCY) }}</div>
        </div>
        <NuxtLink
          v-if="hasItems"
          class="flex min-h-12 items-center justify-center gap-2 bg-signal text-signal-foreground rounded-lg px-[15px] py-2 leading-[1.75] font-semibold w-full shadow-xs transition-colors duration-150 hover:bg-signal/88 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          to="/order-summary"
          @click="$emit('close')"
        >
          <CartIcon class="w-6 h-6" />
          <span> Go to Checkout </span>
        </NuxtLink>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { storeToRefs } from 'pinia';
import CartIcon from '@/assets/icons/cart.svg';
import { useCart } from '~/composables/useCart';
import type { CartProductsInterface } from '~~/types/cart';
import CartProductItem, { type CartLineItem } from '~/components/layout/favorites-cart-modal/cart/CartProductItem.vue';
import { useCartStore } from '~/store/cartStore';
import { cartReadCacheKey, loadCartRead } from '~/composables/loadCartRead';
import { cartEmptyPreset, cartErrorPreset } from '~/components/global/empty-state-presets';
import { formatMoney } from '~~/helpers/money-format';
import { STOREFRONT_CURRENCY } from '~~/types/order/currency';

defineEmits(['close']);

const cartStore = useCartStore();
const { removeFromCart, refreshCart } = useCart();
const { getCartSubtotal, cart } = storeToRefs(cartStore);

const {
  pending: cartReadPending,
  error: cartReadError,
  refresh: refreshCartRead,
} = useAsyncData(cartReadCacheKey('cart-panel'), () => loadCartRead(() => refreshCart()), { server: false });

const hasItems = computed(() => items.value.length > 0);

type ProductImageLike = { ProductImageSmall?: string | null } | Array<{ ProductImageSmall?: string | null } | null> | null | undefined;

function getCartProductThumbnail(item: CartProductsInterface) {
  const productImage = item.productEntity?.details?.ProductImage as ProductImageLike;
  const primaryImage = Array.isArray(productImage) ? productImage.find(Boolean) : productImage;

  return primaryImage?.ProductImageSmall || undefined;
}

// Tracks only the fields the rows render; a deep cart watcher traversed every productEntity on each write (#875).
const items = computed(() =>
  (cart.value?.products || []).map((item: CartProductsInterface): CartLineItem => ({
    id: item.id,
    title: item.productEntity?.name ?? '',
    description: item.productEntity?.description,
    image: getCartProductThumbnail(item),
    productEntity: item.productEntity!,
    quantity: Number(item.stock) + Number(item.backorder_stock || 0),
  })),
);

const deleteProduct = async (object: { id: string }) => {
  try {
    await removeFromCart({ products: [object.id] });
  } catch (error) {
    console.error('Failed to remove cart item', error);
  }
};
</script>
