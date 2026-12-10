<script setup lang="ts">
import { computed, ref } from 'vue';

export interface EdgeCaseRow {
  id?: string;
  category: string;
  severity?: 'P0' | 'P1' | 'P2' | '规则';
  trigger: string;
  uiBehavior: string;
  dataRule: string;
  recovery: string;
}

const props = defineProps<{
  title?: string;
  rows: EdgeCaseRow[];
}>();

const selectedCat = ref<string>('全部');
const query = ref<string>('');

const categories = computed(() => ['全部', ...Array.from(new Set(props.rows.map((r) => r.category)))]);

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return props.rows.filter((r) => {
    if (selectedCat.value !== '全部' && r.category !== selectedCat.value) return false;
    if (!q) return true;
    const hay = [r.id ?? '', r.category, r.trigger, r.uiBehavior, r.dataRule, r.recovery].join(' ').toLowerCase();
    return hay.includes(q);
  });
});

function sevClass(sev?: string): string {
  if (sev === 'P0') return 'red';
  if (sev === 'P1') return 'amber';
  if (sev === 'P2') return 'blue';
  return '';
}
</script>

<template>
  <div class="ec-wrap" data-testid="edge-case-table">
    <div class="ec-bar">
      <div class="ec-cats">
        <button
          v-for="cat in categories"
          :key="cat"
          type="button"
          class="ec-cat-btn"
          :class="{ active: selectedCat === cat }"
          @click="selectedCat = cat"
        >
          {{ cat }}
        </button>
      </div>
      <input
        v-if="rows.length > 3"
        v-model="query"
        type="search"
        class="ec-search"
        placeholder="搜索极端场景或规则…"
        aria-label="搜索极端场景"
      />
    </div>

    <div class="ec-table-scroll">
      <table class="ec-table">
        <thead>
          <tr>
            <th style="width: 110px">类别</th>
            <th style="width: 24%">极端触发条件</th>
            <th style="width: 28%">界面表现与反馈</th>
            <th style="width: 24%">底层口径与隔离规则</th>
            <th style="width: 16%">用户恢复路径</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(r, idx) in filtered" :key="r.id || idx">
            <td>
              <div class="ec-tags">
                <span class="pa-pill">{{ r.category }}</span>
                <span v-if="r.severity" class="pa-pill" :class="sevClass(r.severity)">{{ r.severity }}</span>
              </div>
            </td>
            <td class="ec-strong">{{ r.trigger }}</td>
            <td>{{ r.uiBehavior }}</td>
            <td>{{ r.dataRule }}</td>
            <td>{{ r.recovery }}</td>
          </tr>
          <tr v-if="!filtered.length">
            <td colspan="5" class="ec-empty">没有匹配的极端场景记录</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.ec-wrap {
  margin: 16px 0 26px;
}
.ec-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}
.ec-cats {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ec-cat-btn {
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--pa-hairline);
  background: var(--pa-canvas);
  color: var(--pa-body);
  font-size: 12px;
  cursor: pointer;
}
.ec-cat-btn.active {
  background: var(--pa-blue-soft);
  border-color: var(--pa-blue);
  color: var(--pa-blue-ink);
  font-weight: 600;
}
.ec-search {
  height: 28px;
  width: 210px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--pa-hairline);
  background: var(--pa-canvas);
  color: var(--pa-ink);
  font-size: 12.5px;
}
.ec-table-scroll {
  width: 100%;
  max-width: 100%;
  overflow-x: auto;
  border: 1px solid var(--pa-hairline);
  border-radius: 10px;
  background: var(--pa-canvas);
}
.ec-table {
  display: table !important;
  margin: 0 !important;
  border: none !important;
  width: 100%;
  min-width: 580px;
  font-size: 12.5px;
  border-collapse: collapse;
}
.ec-table th,
.ec-table td {
  border-left: none !important;
  border-right: none !important;
}
.ec-tags {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}
.ec-strong {
  font-weight: 600;
  color: var(--pa-ink);
}
.ec-empty {
  text-align: center;
  color: var(--pa-mute);
  padding: 18px !important;
}
</style>
