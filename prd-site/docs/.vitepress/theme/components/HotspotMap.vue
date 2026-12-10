<script setup lang="ts">
import { computed, ref } from 'vue';
import { withBase } from 'vitepress';

export interface HotspotItem {
  id: number;
  x: number;
  y: number;
  label: string;
  category?: string;
  action: string;
  immediate: string;
  ripple: string;
  persist?: string;
  edge?: string;
}

const props = defineProps<{
  src: string;
  alt: string;
  title?: string;
  caption?: string;
  spots: HotspotItem[];
}>();

const activeId = ref<number>(props.spots[0]?.id ?? 1);
const lightboxOpen = ref(false);

const resolvedSrc = computed(() => withBase(props.src));
const activeSpot = computed(() => props.spots.find((s) => s.id === activeId.value) ?? props.spots[0]);

function selectSpot(id: number) {
  activeId.value = id;
}

function stepSpot(delta: number) {
  if (!props.spots.length) return;
  const idx = props.spots.findIndex((s) => s.id === activeId.value);
  const next = (idx + delta + props.spots.length) % props.spots.length;
  activeId.value = props.spots[next].id;
}
</script>

<template>
  <div class="hm-card" data-testid="hotspot-map">
    <div class="hm-head">
      <div class="hm-head-left">
        <span class="pa-pill ink">热点解剖</span>
        <strong v-if="title" class="hm-title">{{ title }}</strong>
        <span v-else class="hm-title">{{ alt }}</span>
      </div>
      <div class="hm-head-actions">
        <span class="hm-hint">点击图上编号或下方控件名查看联动细节</span>
        <button type="button" class="hm-zoom-btn" @click="lightboxOpen = true">放大原图</button>
      </div>
    </div>

    <div class="hm-stage">
      <img :src="resolvedSrc" :alt="alt" class="hm-img" loading="lazy" />
      <button
        v-for="spot in spots"
        :key="spot.id"
        type="button"
        class="hm-pin"
        :class="{ active: spot.id === activeId }"
        :style="{ left: `${spot.x}%`, top: `${spot.y}%` }"
        :aria-label="`热点 ${spot.id}：${spot.label}`"
        :aria-pressed="spot.id === activeId"
        :title="`${spot.id}. ${spot.label}`"
        @click="selectSpot(spot.id)"
        @mouseenter="selectSpot(spot.id)"
      >
        {{ spot.id }}
      </button>
    </div>

    <div class="hm-pills" role="tablist" aria-label="控件编号索引">
      <button
        v-for="spot in spots"
        :key="spot.id"
        type="button"
        role="tab"
        class="hm-pill-btn"
        :class="{ active: spot.id === activeId }"
        :aria-selected="spot.id === activeId"
        @click="selectSpot(spot.id)"
      >
        <span class="hm-pill-num">{{ spot.id }}</span>
        <span>{{ spot.label }}</span>
      </button>
    </div>

    <div v-if="activeSpot" class="hm-inspector" data-testid="hotspot-inspector">
      <div class="hm-inspector-top">
        <div class="hm-inspector-title">
          <span class="hm-badge-num">{{ activeSpot.id }}</span>
          <span class="hm-name">{{ activeSpot.label }}</span>
          <span v-if="activeSpot.category" class="pa-pill blue">{{ activeSpot.category }}</span>
        </div>
        <div class="hm-nav">
          <button type="button" class="hm-step-btn" aria-label="上一个控件" @click="stepSpot(-1)">←</button>
          <span class="hm-count">{{ spots.findIndex((s) => s.id === activeId) + 1 }} / {{ spots.length }}</span>
          <button type="button" class="hm-step-btn" aria-label="下一个控件" @click="stepSpot(1)">→</button>
        </div>
      </div>

      <div class="hm-grid">
        <div class="hm-cell">
          <div class="hm-k">触发动作</div>
          <div class="hm-v">{{ activeSpot.action }}</div>
        </div>
        <div class="hm-cell">
          <div class="hm-k">即时 UI 变化</div>
          <div class="hm-v">{{ activeSpot.immediate }}</div>
        </div>
        <div class="hm-cell">
          <div class="hm-k">跨区域联动波及</div>
          <div class="hm-v">{{ activeSpot.ripple }}</div>
        </div>
        <div v-if="activeSpot.persist" class="hm-cell">
          <div class="hm-k">状态持久化范围</div>
          <div class="hm-v">{{ activeSpot.persist }}</div>
        </div>
        <div v-if="activeSpot.edge" class="hm-cell hm-cell-wide">
          <div class="hm-k">极端 / 禁用边界</div>
          <div class="hm-v hm-v-edge">{{ activeSpot.edge }}</div>
        </div>
      </div>
    </div>

    <p v-if="caption" class="hm-caption">{{ caption }}</p>

    <div v-if="lightboxOpen" class="hm-lightbox" role="dialog" aria-modal="true" @click.self="lightboxOpen = false">
      <div class="hm-lightbox-inner">
        <div class="hm-lightbox-bar">
          <span>{{ title || alt }}</span>
          <button type="button" class="hm-zoom-btn" @click="lightboxOpen = false">关闭</button>
        </div>
        <img :src="resolvedSrc" :alt="alt" class="hm-lightbox-img" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.hm-card {
  margin: 20px 0 28px;
  border: 1px solid var(--pa-hairline);
  border-radius: 10px;
  background: var(--pa-canvas);
  overflow: hidden;
}
.hm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 14px;
  background: var(--pa-soft);
  border-bottom: 1px solid var(--pa-hairline);
}
.hm-head-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.hm-title {
  font-size: 13.5px;
  color: var(--pa-ink);
}
.hm-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}
.hm-hint {
  font-size: 12px;
  color: var(--pa-mute);
}
.hm-zoom-btn {
  height: 24px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--pa-hairline);
  background: var(--pa-canvas);
  color: var(--pa-body);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.hm-zoom-btn:hover {
  border-color: var(--pa-blue);
  color: var(--pa-blue);
}
.hm-stage {
  position: relative;
  width: 100%;
  background: var(--pa-soft2);
  border-bottom: 1px solid var(--pa-hairline);
  line-height: 0;
}
.hm-img {
  width: 100%;
  height: auto;
  display: block;
}
.hm-pin {
  position: absolute;
  transform: translate(-50%, -50%);
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 2px solid #ffffff;
  background: #171717;
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.28);
  transition: transform 140ms ease, background-color 140ms ease, box-shadow 140ms ease;
  z-index: 2;
}
.hm-pin:hover,
.hm-pin.active {
  background: var(--pa-blue);
  transform: translate(-50%, -50%) scale(1.18);
  box-shadow: 0 0 0 4px rgba(0, 112, 243, 0.25), 0 3px 10px rgba(0, 112, 243, 0.35);
  z-index: 4;
}
.hm-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 10px 14px;
  background: var(--pa-soft);
  border-bottom: 1px solid var(--pa-hairline);
}
.hm-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px 0 5px;
  border-radius: 999px;
  border: 1px solid var(--pa-hairline);
  background: var(--pa-canvas);
  color: var(--pa-body);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;
}
.hm-pill-btn:hover {
  border-color: var(--pa-hairline-strong);
  color: var(--pa-ink);
}
.hm-pill-btn.active {
  border-color: var(--pa-blue);
  background: var(--pa-blue-soft);
  color: var(--pa-blue-ink);
  font-weight: 600;
}
.hm-pill-num {
  width: 17px;
  height: 17px;
  border-radius: 999px;
  background: var(--pa-soft2);
  color: var(--pa-ink);
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.hm-pill-btn.active .hm-pill-num {
  background: var(--pa-blue);
  color: #ffffff;
}
.hm-inspector {
  padding: 14px 16px 16px;
  background: var(--pa-canvas);
}
.hm-inspector-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}
.hm-inspector-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.hm-badge-num {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  background: var(--pa-blue);
  color: #ffffff;
  font-size: 12px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.hm-name {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--pa-ink);
}
.hm-nav {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.hm-step-btn {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--pa-hairline);
  background: var(--pa-canvas);
  color: var(--pa-ink);
  cursor: pointer;
}
.hm-step-btn:hover {
  border-color: var(--pa-blue);
  color: var(--pa-blue);
}
.hm-count {
  font-size: 12px;
  color: var(--pa-mute);
  min-width: 36px;
  text-align: center;
}
.hm-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 680px) {
  .hm-grid {
    grid-template-columns: 1fr;
  }
}
.hm-cell {
  border: 1px solid var(--pa-hairline);
  border-radius: 8px;
  padding: 9px 11px;
  background: var(--pa-soft);
}
.hm-cell-wide {
  grid-column: 1 / -1;
  background: var(--pa-amber-soft);
  border-color: rgba(217, 119, 6, 0.3);
}
.hm-k {
  font-size: 11px;
  font-weight: 600;
  color: var(--pa-mute);
  margin-bottom: 4px;
}
.hm-cell-wide .hm-k {
  color: var(--pa-amber-ink);
}
.hm-v {
  font-size: 13px;
  line-height: 1.55;
  color: var(--pa-ink);
}
.hm-v-edge {
  color: var(--pa-amber-ink);
}
.hm-caption {
  margin: 0;
  padding: 8px 16px 12px;
  font-size: 12px;
  color: var(--pa-mute);
  border-top: 1px solid var(--pa-hairline);
  background: var(--pa-soft);
}
.hm-lightbox {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.72);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  z-index: 9999;
}
.hm-lightbox-inner {
  max-width: 94vw;
  max-height: 92vh;
  background: var(--pa-canvas);
  border-radius: 10px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.hm-lightbox-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--pa-hairline);
  font-size: 13px;
  font-weight: 600;
}
.hm-lightbox-img {
  max-width: 94vw;
  max-height: calc(92vh - 46px);
  object-fit: contain;
  display: block;
}
</style>
