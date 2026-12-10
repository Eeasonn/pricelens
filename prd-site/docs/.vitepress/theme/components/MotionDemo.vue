<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { withBase } from 'vitepress';
import LiveTryLink from './LiveTryLink.vue';

export interface MotionStep {
  at: number;
  label: string;
  detail: string;
}

const props = defineProps<{
  src: string;
  poster?: string;
  title: string;
  badge?: string;
  summary?: string;
  steps?: MotionStep[];
  tryQuery?: string;
  tryLabel?: string;
}>();

const videoRef = ref<HTMLVideoElement | null>(null);
const containerRef = ref<HTMLElement | null>(null);
const playing = ref(true);
const currentTime = ref(0);
const duration = ref(0);
const rate = ref<number>(1);
const userPaused = ref(false);

const resolvedSrc = computed(() => withBase(props.src));
const resolvedPoster = computed(() => (props.poster ? withBase(props.poster) : undefined));

const activeStepIdx = computed(() => {
  const list = props.steps ?? [];
  if (!list.length) return -1;
  let idx = 0;
  for (let i = 0; i < list.length; i++) {
    if (currentTime.value + 0.08 >= list[i].at) idx = i;
  }
  return idx;
});

const progressPct = computed(() => {
  if (!duration.value || duration.value <= 0) return 0;
  return Math.min(100, Math.max(0, (currentTime.value / duration.value) * 100));
});

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0.0s';
  return `${sec.toFixed(1)}s`;
}

function togglePlay() {
  const v = videoRef.value;
  if (!v) return;
  if (v.paused) {
    userPaused.value = false;
    void v.play();
  } else {
    userPaused.value = true;
    v.pause();
  }
}

function restart() {
  const v = videoRef.value;
  if (!v) return;
  v.currentTime = 0;
  userPaused.value = false;
  void v.play();
}

function cycleRate() {
  const rates = [0.5, 1, 1.5];
  const next = rates[(rates.indexOf(rate.value) + 1) % rates.length];
  rate.value = next;
  if (videoRef.value) videoRef.value.playbackRate = next;
}

function seekTo(sec: number) {
  const v = videoRef.value;
  if (!v) return;
  v.currentTime = Math.max(0, Math.min(duration.value || sec, sec));
  currentTime.value = v.currentTime;
}

function onScrub(ev: Event) {
  const input = ev.target as HTMLInputElement;
  seekTo(Number(input.value));
}

let observer: IntersectionObserver | null = null;

onMounted(() => {
  const v = videoRef.value;
  if (!v) return;
  v.playbackRate = rate.value;
  if (typeof IntersectionObserver !== 'undefined' && containerRef.value) {
    observer = new IntersectionObserver(
      (entries) => {
        const visible = entries[0]?.isIntersecting ?? true;
        if (!v) return;
        if (visible && !userPaused.value) {
          void v.play().catch(() => {});
        } else if (!visible && !v.paused) {
          v.pause();
        }
      },
      { threshold: 0.2 },
    );
    observer.observe(containerRef.value);
  }
});

onBeforeUnmount(() => {
  observer?.disconnect();
});
</script>

<template>
  <div ref="containerRef" class="md-card" data-testid="motion-demo">
    <div class="md-head">
      <div class="md-head-left">
        <span class="pa-pill blue">{{ badge || '实机交互动图' }}</span>
        <strong class="md-title">{{ title }}</strong>
      </div>
      <div class="md-head-right">
        <LiveTryLink v-if="tryQuery" :query="tryQuery" :label="tryLabel || '在线试一试'" compact />
      </div>
    </div>

    <p v-if="summary" class="md-summary">{{ summary }}</p>

    <div class="md-video-wrap" @click="togglePlay">
      <video
        ref="videoRef"
        class="md-video"
        :src="resolvedSrc"
        :poster="resolvedPoster"
        autoplay
        loop
        muted
        playsinline
        preload="metadata"
        @play="playing = true"
        @pause="playing = false"
        @loadedmetadata="duration = videoRef?.duration || 0"
        @timeupdate="currentTime = videoRef?.currentTime || 0"
      />
      <span v-if="!playing" class="md-pause-badge">已暂停 · 点击继续播放</span>
    </div>

    <div class="md-controls">
      <button type="button" class="md-ctl-btn" @click="togglePlay">
        {{ playing ? '暂停' : '播放' }}
      </button>
      <button type="button" class="md-ctl-btn" @click="restart">重播</button>
      <button type="button" class="md-ctl-btn" @click="cycleRate">{{ rate }}×</button>
      <div class="md-scrub-wrap">
        <input
          type="range"
          class="md-scrub"
          min="0"
          :max="duration || 10"
          step="0.05"
          :value="currentTime"
          aria-label="播放进度"
          @input="onScrub"
        />
        <div class="md-scrub-bar" :style="{ width: `${progressPct}%` }" />
      </div>
      <span class="md-time">{{ fmtTime(currentTime) }} / {{ fmtTime(duration) }}</span>
    </div>

    <div v-if="steps && steps.length" class="md-steps" role="list">
      <button
        v-for="(step, idx) in steps"
        :key="idx"
        type="button"
        class="md-step"
        :class="{ active: idx === activeStepIdx }"
        @click="seekTo(step.at)"
      >
        <span class="md-step-idx">{{ idx + 1 }}</span>
        <span class="md-step-body">
          <span class="md-step-top">
            <span class="md-step-label">{{ step.label }}</span>
            <span class="md-step-at">{{ fmtTime(step.at) }}</span>
          </span>
          <span class="md-step-detail">{{ step.detail }}</span>
        </span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.md-card {
  margin: 20px 0 28px;
  border: 1px solid var(--pa-hairline);
  border-radius: 10px;
  background: var(--pa-canvas);
  overflow: hidden;
}
.md-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 14px;
  background: var(--pa-soft);
  border-bottom: 1px solid var(--pa-hairline);
}
.md-head-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.md-title {
  font-size: 13.5px;
  color: var(--pa-ink);
}
.md-summary {
  margin: 0;
  padding: 8px 14px;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--pa-body);
  background: var(--pa-canvas);
  border-bottom: 1px solid var(--pa-hairline);
}
.md-video-wrap {
  position: relative;
  background: #111111;
  cursor: pointer;
  line-height: 0;
}
.md-video {
  width: 100%;
  height: auto;
  display: block;
}
.md-pause-badge {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  padding: 6px 14px;
  border-radius: 999px;
  background: rgba(23, 23, 23, 0.84);
  color: #ffffff;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.4;
  pointer-events: none;
}
.md-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--pa-soft);
  border-top: 1px solid var(--pa-hairline);
  border-bottom: 1px solid var(--pa-hairline);
}
.md-ctl-btn {
  height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--pa-hairline);
  background: var(--pa-canvas);
  color: var(--pa-ink);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.md-ctl-btn:hover {
  border-color: var(--pa-blue);
  color: var(--pa-blue);
}
.md-scrub-wrap {
  position: relative;
  flex: 1;
  height: 18px;
  display: flex;
  align-items: center;
}
.md-scrub {
  width: 100%;
  margin: 0;
  accent-color: var(--pa-blue);
  cursor: pointer;
  position: relative;
  z-index: 2;
}
.md-scrub-bar {
  display: none;
}
.md-time {
  font-size: 11.5px;
  color: var(--pa-mute);
  min-width: 78px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.md-steps {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 8px;
  padding: 10px 12px 12px;
  background: var(--pa-canvas);
}
.md-step {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--pa-hairline);
  background: var(--pa-soft);
  text-align: left;
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease;
}
.md-step:hover {
  border-color: var(--pa-hairline-strong);
}
.md-step.active {
  border-color: var(--pa-blue);
  background: var(--pa-blue-soft);
}
.md-step-idx {
  width: 19px;
  height: 19px;
  border-radius: 999px;
  background: var(--pa-soft2);
  color: var(--pa-ink);
  font-size: 11px;
  font-weight: 700;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 1px;
}
.md-step.active .md-step-idx {
  background: var(--pa-blue);
  color: #ffffff;
}
.md-step-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.md-step-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.md-step-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--pa-ink);
}
.md-step.active .md-step-label {
  color: var(--pa-blue-ink);
}
.md-step-at {
  font-size: 11px;
  color: var(--pa-mute);
  flex-shrink: 0;
}
.md-step-detail {
  font-size: 12px;
  line-height: 1.45;
  color: var(--pa-body);
}
</style>
