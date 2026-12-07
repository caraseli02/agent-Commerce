<template>
  <div class="flex min-w-[140px] flex-wrap items-center gap-2">
    <span class="flex items-center">
      <span :class="statusColor" class="h-3 w-3 mr-2 rounded-full text-xs text-white flex justify-center items-center" aria-hidden="true" />
      <span>{{ status }}</span>
    </span>
    <UiBadge v-if="needsAttention" variant="destructive"> Needs attention </UiBadge>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{
  status: string;
  options: Record<string, string>;
  needsAttention?: boolean;
}>();

const statusColor = computed(() => {
  return props.options[props.status];
});
</script>
