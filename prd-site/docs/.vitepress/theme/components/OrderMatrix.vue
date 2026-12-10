<script setup lang="ts">
import { computed, ref } from 'vue';

export interface OrderCase {
  id: string;
  tag: string;
  scenario: string;
  orderA: string[];
  orderB: string[];
  riskWithoutRule: string;
  contract: string;
  priorityRule: string;
  codeRef?: string;
}

const props = defineProps<{
  title?: string;
  cases: OrderCase[];
}>();

const selectedTag = ref<string>('全部');
const query = ref<string>('');

const tags = computed(() => ['全部', ...Array.from(new Set(props.cases.map((c) => c.tag)))]);

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return props.cases.filter((c) => {
    if (selectedTag.value !== '全部' && c.tag !== selectedTag.value) return false;
    if (!q) return true;
    const hay = [c.id, c.tag, c.scenario, ...c.orderA, ...c.orderB, c.riskWithoutRule, c.contract, c.priorityRule].join(' ').toLowerCase();
    return hay.includes(q);
  });
});
</script>

<template>
  <div class="om-wrap" data-testid="order-matrix">
    <div v-if="title || tags.length > 2" class="om-bar">
      <div class="om-tags">
        <button
          v-for="t in tags"
          :key="t"
          type="button"
          class="om-tag-btn"
          :class="{ active: selectedTag === t }"
          @click="selectedTag = t"
        >
          {{ t }}
        </button>
      </div>
      <input
        v-if="cases.length > 3"
        v-model="query"
        type="search"
        class="om-search"
        placeholder="筛选交互顺序关键词…"
        aria-label="筛选点击顺序契约"
      />
    </div>

    <div class="om-list">
      <article v-for="item in filtered" :key="item.id" class="om-card">
        <div class="om-card-head">
          <div class="om-card-title">
            <span class="pa-pill ink">{{ item.id }}</span>
            <span class="pa-pill blue">{{ item.tag }}</span>
            <strong>{{ item.scenario }}</strong>
          </div>
          <code v-if="item.codeRef" class="om-ref">{{ item.codeRef }}</code>
        </div>

        <div class="om-lanes">
          <div class="om-lane">
            <div class="om-lane-k">路径 A（先 A 后 B）</div>
            <div class="om-flow">
              <template v-for="(step, idx) in item.orderA" :key="idx">
                <span class="om-step">{{ step }}</span>
                <span v-if="idx < item.orderA.length - 1" class="om-arrow">→</span>
              </template>
            </div>
          </div>
          <div class="om-lane">
            <div class="om-lane-k">路径 B（先 B 后 A）</div>
            <div class="om-flow">
              <template v-for="(step, idx) in item.orderB" :key="idx">
                <span class="om-step">{{ step }}</span>
                <span v-if="idx < item.orderB.length - 1" class="om-arrow">→</span>
              </template>
            </div>
          </div>
        </div>

        <div class="om-rules">
          <div class="om-rule risk">
            <span class="om-rule-k">若无约束的典型隐患</span>
            <span class="om-rule-v">{{ item.riskWithoutRule }}</span>
          </div>
          <div class="om-rule ok">
            <span class="om-rule-k">现行产品确定性契约</span>
            <span class="om-rule-v">{{ item.contract }}</span>
          </div>
          <div class="om-rule prio">
            <span class="om-rule-k">状态优先级裁决</span>
            <span class="om-rule-v">{{ item.priorityRule }}</span>
          </div>
        </div>
      </article>

      <div v-if="!filtered.length" class="om-empty">当前筛选条件下无匹配的顺序契约</div>
    </div>
  </div>
</template>

<style scoped>
.om-wrap {
  margin: 18px 0 28px;
}
.om-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}
.om-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.om-tag-btn {
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--pa-hairline);
  background: var(--pa-canvas);
  color: var(--pa-body);
  font-size: 12px;
  cursor: pointer;
}
.om-tag-btn.active {
  background: var(--pa-blue-soft);
  border-color: var(--pa-blue);
  color: var(--pa-blue-ink);
  font-weight: 600;
}
.om-search {
  height: 28px;
  width: 210px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--pa-hairline);
  background: var(--pa-canvas);
  color: var(--pa-ink);
  font-size: 12.5px;
}
.om-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.om-card {
  border: 1px solid var(--pa-hairline);
  border-radius: 10px;
  background: var(--pa-canvas);
  overflow: hidden;
}
.om-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 14px;
  background: var(--pa-soft);
  border-bottom: 1px solid var(--pa-hairline);
  font-size: 13.5px;
  color: var(--pa-ink);
}
.om-card-title {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.om-ref {
  font-size: 11px;
  color: var(--pa-mute);
  background: var(--pa-soft2);
  padding: 2px 6px;
  border-radius: 4px;
}
.om-lanes {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--pa-hairline);
}
@media (max-width: 720px) {
  .om-lanes {
    grid-template-columns: 1fr;
  }
}
.om-lane {
  border: 1px solid var(--pa-hairline);
  border-radius: 8px;
  padding: 9px 10px;
  background: var(--pa-soft);
}
.om-lane-k {
  font-size: 11px;
  font-weight: 600;
  color: var(--pa-mute);
  margin-bottom: 6px;
}
.om-flow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.om-step {
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--pa-hairline-strong);
  background: var(--pa-canvas);
  color: var(--pa-ink);
  font-size: 12px;
  font-weight: 500;
}
.om-arrow {
  color: var(--pa-mute);
  font-size: 12px;
  font-weight: 600;
}
.om-rules {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding: 10px 14px 12px;
}
@media (max-width: 820px) {
  .om-rules {
    grid-template-columns: 1fr;
  }
}
.om-rule {
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12.5px;
  line-height: 1.5;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.om-rule.risk {
  background: var(--pa-amber-soft);
  border: 1px solid rgba(217, 119, 6, 0.25);
  color: var(--pa-amber-ink);
}
.om-rule.ok {
  background: var(--pa-blue-soft);
  border: 1px solid rgba(0, 112, 243, 0.25);
  color: var(--pa-blue-ink);
}
.om-rule.prio {
  background: var(--pa-soft);
  border: 1px solid var(--pa-hairline);
  color: var(--pa-ink);
}
.om-rule-k {
  font-size: 11px;
  font-weight: 700;
  opacity: 0.85;
}
.om-empty {
  padding: 20px;
  text-align: center;
  color: var(--pa-mute);
  font-size: 13px;
  border: 1px dashed var(--pa-hairline-strong);
  border-radius: 8px;
}
</style>
