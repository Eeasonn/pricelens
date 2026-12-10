<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';

const props = defineProps<{
  code: string;
  caption?: string;
}>();

const svgHtml = ref<string>('');
const errMsg = ref<string>('');
let renderCounter = 0;

async function renderDiagram() {
  if (typeof window === 'undefined') return;
  try {
    const mod = await import('mermaid');
    const mermaid = mod.default;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'loose',
      theme: 'base',
      flowchart: {
        htmlLabels: true,
        padding: 22,
        nodeSpacing: 38,
        rankSpacing: 48,
        useMaxWidth: true,
      },
      themeVariables: {
        fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, PingFang SC, Microsoft YaHei, sans-serif',
        fontSize: '13px',
        primaryColor: '#fafafa',
        primaryBorderColor: '#171717',
        primaryTextColor: '#171717',
        secondaryColor: '#f0f7ff',
        secondaryBorderColor: '#0070f3',
        secondaryTextColor: '#0759c5',
        tertiaryColor: '#fffbeb',
        tertiaryBorderColor: '#d97706',
        tertiaryTextColor: '#92400e',
        lineColor: '#525252',
      },
    });
    renderCounter += 1;
    const id = `pa-mermaid-${Date.now()}-${renderCounter}-${Math.floor(Math.random() * 10000)}`;
    const { svg } = await mermaid.render(id, props.code.trim());
    svgHtml.value = svg;
    errMsg.value = '';
  } catch (err) {
    errMsg.value = String(err);
  }
}

onMounted(() => {
  void renderDiagram();
});

watch(() => props.code, () => {
  void renderDiagram();
});
</script>

<template>
  <figure class="mmd-box" data-testid="mermaid-diagram">
    <div v-if="svgHtml" class="mmd-svg" v-html="svgHtml" />
    <pre v-else-if="errMsg" class="mmd-err">{{ errMsg }}</pre>
    <div v-else class="mmd-loading">正在渲染架构图…</div>
    <figcaption v-if="caption" class="mmd-cap">{{ caption }}</figcaption>
  </figure>
</template>

<style scoped>
.mmd-box {
  margin: 18px 0 24px;
  border: 1px solid var(--pa-hairline);
  border-radius: 10px;
  background: var(--pa-canvas);
  padding: 16px;
  overflow-x: auto;
}
.mmd-svg {
  display: flex;
  justify-content: center;
}
.mmd-svg :deep(svg) {
  max-width: 100%;
  height: auto;
}
.mmd-svg :deep(foreignObject) {
  overflow: visible;
}
.mmd-svg :deep(.nodeLabel),
.mmd-svg :deep(.edgeLabel) {
  line-height: 1.42 !important;
  font-size: 12.5px !important;
  color: #171717 !important;
}
.mmd-loading {
  text-align: center;
  padding: 24px;
  font-size: 12.5px;
  color: var(--pa-mute);
}
.mmd-err {
  font-size: 12px;
  color: var(--pa-red-ink);
  background: var(--pa-red-soft);
  padding: 10px;
  border-radius: 6px;
}
.mmd-cap {
  margin-top: 10px;
  text-align: center;
  font-size: 12px;
  color: var(--pa-mute);
}
</style>
