<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  query?: string;
  label?: string;
  compact?: boolean;
}>();

const href = computed(() => {
  const q = props.query ? (props.query.startsWith('?') ? props.query : `?${props.query}`) : '';
  return `https://eeasonn.github.io/pricelens/${q}`;
});
</script>

<template>
  <a
    :href="href"
    target="_blank"
    rel="noopener noreferrer"
    class="lt-link"
    :class="{ compact }"
    data-testid="live-try-link"
  >
    <span>{{ label || '在线看板试一试' }}</span>
    <span aria-hidden="true">↗</span>
  </a>
</template>

<style scoped>
.lt-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 11px;
  border-radius: 6px;
  border: 1px solid var(--pa-hairline-strong);
  background: var(--pa-canvas);
  color: var(--pa-ink) !important;
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none !important;
  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;
  white-space: nowrap;
}
.lt-link.compact {
  height: 24px;
  padding: 0 9px;
  font-size: 12px;
}
.lt-link:hover {
  border-color: var(--pa-blue);
  background: var(--pa-blue-soft);
  color: var(--pa-blue-ink) !important;
}
</style>
