<script setup lang="ts">
import { ref } from 'vue';
import { withBase } from 'vitepress';

export interface GalleryItem {
  src: string;
  alt: string;
  caption: string;
}

defineProps<{
  items: GalleryItem[];
  columns?: number;
}>();

const zoomed = ref<GalleryItem | null>(null);
</script>

<template>
  <div
    class="mg-grid"
    :style="{ '--mg-cols': columns || 2 }"
    data-testid="media-gallery"
  >
    <figure
      v-for="(item, i) in items"
      :key="i"
      class="mg-item"
      @click="zoomed = item"
    >
      <img :src="withBase(item.src)" :alt="item.alt" class="mg-img" loading="lazy" />
      <figcaption class="mg-cap">
        <span>{{ item.caption }}</span>
        <span class="mg-zoom-hint">点击放大</span>
      </figcaption>
    </figure>

    <div v-if="zoomed" class="mg-lightbox" role="dialog" aria-modal="true" @click.self="zoomed = null">
      <div class="mg-lightbox-inner">
        <div class="mg-lightbox-bar">
          <span>{{ zoomed.caption }}</span>
          <button type="button" class="mg-close" @click="zoomed = null">关闭</button>
        </div>
        <img :src="withBase(zoomed.src)" :alt="zoomed.alt" class="mg-lightbox-img" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.mg-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 12px;
  margin: 16px 0 24px;
}
.mg-item {
  margin: 0;
  border: 1px solid var(--pa-hairline);
  border-radius: 8px;
  overflow: hidden;
  background: var(--pa-soft);
  cursor: zoom-in;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.mg-item:hover {
  border-color: var(--pa-blue);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.06);
}
.mg-img {
  width: 100%;
  height: auto;
  display: block;
}
.mg-cap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  font-size: 12px;
  color: var(--pa-body);
  border-top: 1px solid var(--pa-hairline);
}
.mg-zoom-hint {
  font-size: 11px;
  color: var(--pa-mute);
  flex-shrink: 0;
}
.mg-lightbox {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.72);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  z-index: 9999;
}
.mg-lightbox-inner {
  max-width: 94vw;
  max-height: 92vh;
  background: var(--pa-canvas);
  border-radius: 10px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.mg-lightbox-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--pa-hairline);
  font-size: 13px;
  font-weight: 600;
  color: var(--pa-ink);
}
.mg-close {
  height: 24px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--pa-hairline);
  background: var(--pa-canvas);
  color: var(--pa-body);
  font-size: 12px;
  cursor: pointer;
}
.mg-lightbox-img {
  max-width: 94vw;
  max-height: calc(92vh - 46px);
  object-fit: contain;
  display: block;
}
</style>
