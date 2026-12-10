<script setup lang="ts">
import LiveTryLink from './LiveTryLink.vue';

defineProps<{
  module: string;
  roles: string;
  surfaces: string;
  source?: string;
  tryQuery?: string;
}>();
</script>

<template>
  <div class="sm-strip" data-testid="spec-meta">
    <div class="sm-items">
      <div class="sm-item">
        <span class="sm-k">所属模块</span>
        <span class="pa-pill ink">{{ module }}</span>
      </div>
      <div class="sm-item">
        <span class="sm-k">可见角色</span>
        <span class="pa-pill blue">{{ roles }}</span>
      </div>
      <div class="sm-item">
        <span class="sm-k">生效形态</span>
        <span class="pa-pill">{{ surfaces }}</span>
      </div>
      <div v-if="source" class="sm-item">
        <span class="sm-k">源码真源</span>
        <code class="sm-code">{{ source }}</code>
      </div>
    </div>
    <LiveTryLink v-if="tryQuery" :query="tryQuery" compact />
  </div>
</template>

<style scoped>
.sm-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 10px 14px;
  margin: 12px 0 22px;
  border: 1px solid var(--pa-hairline);
  border-radius: 10px;
  background: var(--pa-soft);
}
.sm-items {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}
.sm-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.sm-k {
  font-size: 11.5px;
  color: var(--pa-mute);
  font-weight: 600;
}
.sm-code {
  font-size: 11.5px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--pa-canvas);
  border: 1px solid var(--pa-hairline);
  color: var(--pa-body);
}
</style>
