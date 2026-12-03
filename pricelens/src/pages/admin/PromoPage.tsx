// ============================================================
// 数据管理台 · 大促档期（Direction B · 25 国 × 12 月跨国全景甘特 + 按节日批量下发）：
//  · 顶部筛选条：动态地区部 Segmented（全部 + dimRegion 去重 region_name）+ 配置状态（全部/已配/未配）
//    + 年份 + 搜索（国家中文名 / 促销名 / 平台）+ 视图切换（全景甘特 | 明细列表）
//    + 「+ 按节日批量配多国」+ TableQuickIO('大促表')。
//  · 全景甘特视图（默认）：按地区部分组列出 dimRegion 全部国家（含 0 档未配国家），列 = 1月–12月，
//    每个国家的大促按非重叠子轨排布；左侧复选框支持多选国家批量下发或复制档期；
//    点任一国家行弹右侧 460px Drawer（内无国家列，直接维护该国促销名/起止日/平台/复制/新增）。
//  · 按节日批量下发 Drawer：常见节日一键填名与默认起止日 + 动态按地区部分组的国家多选网格
//    （支持整地区部一键勾选 / 只选未配国家）→ 一次写入草稿，统一保存刷新。
//  · 明细列表视图：传统全表筛选编辑，与甘特共用同一份 useDraftRows('大促表') 草稿。
// ============================================================
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Checkbox, DatePicker, Drawer, Empty, Input, Segmented, Select, Space, Table, Tooltip } from 'antd';
import { CalendarOutlined, CopyOutlined, DeleteOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { dimChannel, dimRegion } from '../../data';
import { fetchAllRows, type TableRow } from '../../data/adminApi';
import { color, radius, selectAccent, selectSoft, selectSoftInk, space } from '../../theme/tokens';
import { AdminCard, AdminProvider, DirtyBar, StatusTag, adminFont, countryNameOf, countryOptions, dirtyRowClass, errorRowClass, formatInt } from './adminUi';
import { platformsOf } from './productOptions';
import { rowKeyOf, useDraftRows } from './useDraftRows';
import TableQuickIO from './TableQuickIO';

const PLAT_SEP = '、';
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

interface FestivalPreset {
  label: string;
  name: string;
  startMD: string;
  endMD: string;
}

const FESTIVAL_PRESETS: FestivalPreset[] = [
  { label: '黑五 Black Friday', name: 'Black Friday', startMD: '11-20', endMD: '11-30' },
  { label: '圣诞季', name: '圣诞季', startMD: '12-15', endMD: '12-26' },
  { label: '返校季', name: '返校季', startMD: '08-15', endMD: '09-10' },
  { label: '斋月 Ramadan', name: '斋月 Ramadan', startMD: '02-18', endMD: '03-19' },
  { label: '开斋节', name: '开斋节', startMD: '03-20', endMD: '03-25' },
  { label: '亚马逊 Prime Day', name: 'Prime Day', startMD: '07-14', endMD: '07-17' },
  { label: '双十一 11.11', name: '11.11 大促', startMD: '11-01', endMD: '11-12' },
];

interface GanttBar {
  row: TableRow;
  key: string;
  leftPct: number;
  widthPct: number;
  track: number;
  dirty: boolean;
}

/** 把某国在指定年份内的促销行排成不重叠的横向子轨 */
function layoutGanttBars(rows: TableRow[], year: number, dirtyKeys: ReadonlySet<string>): { bars: GanttBar[]; tracks: number } {
  const yearStart = dayjs(`${year}-01-01`).valueOf();
  const yearEnd = dayjs(`${year}-12-31`).endOf('day').valueOf();
  const span = Math.max(1, yearEnd - yearStart);

  const items: { row: TableRow; key: string; startMs: number; endMs: number; leftPct: number; widthPct: number }[] = [];
  for (const r of rows) {
    const s = dayjs(r['开始']);
    const e = dayjs(r['结束'] || r['开始']);
    if (!s.isValid() || !e.isValid()) continue;
    const sMs = s.startOf('day').valueOf();
    const eMs = e.endOf('day').valueOf();
    if (eMs < yearStart || sMs > yearEnd) continue;
    const clampedS = Math.max(yearStart, sMs);
    const clampedE = Math.min(yearEnd, Math.max(clampedS, eMs));
    const leftPct = ((clampedS - yearStart) / span) * 100;
    const widthPct = Math.max(1.8, ((clampedE - clampedS) / span) * 100);
    items.push({ row: r, key: rowKeyOf(r), startMs: clampedS, endMs: clampedE, leftPct, widthPct });
  }
  items.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  const trackEnds: number[] = [];
  const bars: GanttBar[] = [];
  for (const it of items) {
    let track = trackEnds.findIndex((endPct) => endPct + 0.4 <= it.leftPct);
    if (track < 0) {
      track = trackEnds.length;
      trackEnds.push(it.leftPct + it.widthPct);
    } else {
      trackEnds[track] = it.leftPct + it.widthPct;
    }
    bars.push({
      row: it.row,
      key: it.key,
      leftPct: it.leftPct,
      widthPct: Math.min(100 - it.leftPct, it.widthPct),
      track,
      dirty: dirtyKeys.has(it.key),
    });
  }
  return { bars, tracks: Math.max(1, trackEnds.length) };
}

export default function PromoPage({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [regionFilter, setRegionFilter] = useState<string>('全部');
  const [configFilter, setConfigFilter] = useState<'all' | 'configured' | 'empty'>('all');
  const [query, setQuery] = useState('');
  const [view, setView] = useState<'gantt' | 'list'>('gantt');
  const [year, setYear] = useState<number>(() => new Date().getFullYear());
  const [yearInited, setYearInited] = useState(false);

  const [selectedCountries, setSelectedCountries] = useState<ReadonlySet<string>>(new Set());
  const [drawerCountry, setDrawerCountry] = useState<string | null>(null);
  const [copyFromCountry, setCopyFromCountry] = useState<string | null>(null);

  // 按节日批量下发 Drawer
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchName, setBatchName] = useState('');
  const [batchStart, setBatchStart] = useState<string>('');
  const [batchEnd, setBatchEnd] = useState<string>('');
  const [batchCountries, setBatchCountries] = useState<ReadonlySet<string>>(new Set());

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const draft = useDraftRows('大促表');
  const co = useMemo(() => new Map(countryOptions().map((o, i) => [o.value, i])), []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('大促表');
      const sorted = [...r.rows].sort(
        (a, b) => (co.get(a['国家']) ?? 1e9) - (co.get(b['国家']) ?? 1e9) || (a['开始'] < b['开始'] ? -1 : a['开始'] > b['开始'] ? 1 : 0),
      );
      draft.setBase(sorted);
      if (!yearInited && sorted.length) {
        const yearCounts = new Map<number, number>();
        for (const row of sorted) {
          const y = Number((row['开始'] ?? '').slice(0, 4));
          if (y >= 2020 && y <= 2035) yearCounts.set(y, (yearCounts.get(y) ?? 0) + 1);
        }
        const topYear = [...yearCounts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
        if (topYear) setYear(topYear);
        setYearInited(true);
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 动态地区部与国家分组（完全由 dimRegion 驱动，绝不硬编码地区部或国家名） */
  const regionGroups = useMemo(() => {
    const map = new Map<string, { name: string; minSort: number; countries: (typeof dimRegion)[number][] }>();
    for (const r of [...dimRegion].sort((a, b) => a.sort - b.sort)) {
      const key = r.region_name || '其他地区';
      const entry = map.get(key) ?? { name: key, minSort: r.sort, countries: [] };
      entry.countries.push(r);
      entry.minSort = Math.min(entry.minSort, r.sort);
      map.set(key, entry);
    }
    return [...map.values()].sort((a, b) => a.minSort - b.minSort);
  }, []);

  const regionNames = useMemo(() => ['全部', ...regionGroups.map((g) => g.name)], [regionGroups]);
  const countries = useMemo(() => countryOptions(), []);

  /** 按国家代码聚合的促销行 */
  const rowsByCountry = useMemo(() => {
    const m = new Map<string, TableRow[]>();
    for (const r of draft.rows) {
      const cc = r['国家'] ?? '';
      const arr = m.get(cc);
      if (arr) arr.push(r);
      else m.set(cc, [r]);
    }
    return m;
  }, [draft.rows]);

  const yearOptions = useMemo(() => {
    const set = new Set<number>([year, new Date().getFullYear()]);
    for (const r of draft.rows) {
      const y = Number((r['开始'] ?? '').slice(0, 4));
      if (y >= 2020 && y <= 2035) set.add(y);
    }
    return [...set].sort((a, b) => a - b).map((y) => ({ value: y, label: `${y} 年` }));
  }, [draft.rows, year]);

  /** 过滤后的地区部 × 国家（用于全景甘特） */
  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return regionGroups
      .filter((g) => regionFilter === '全部' || g.name === regionFilter)
      .map((g) => {
        const list = g.countries.filter((c) => {
          const promos = rowsByCountry.get(c.country_code) ?? [];
          if (configFilter === 'configured' && promos.length === 0) return false;
          if (configFilter === 'empty' && promos.length > 0) return false;
          if (!q) return true;
          if (c.country_name.toLowerCase().includes(q) || c.country_code.toLowerCase().includes(q)) return true;
          return promos.some(
            (p) => (p['促销名'] ?? '').toLowerCase().includes(q) || (p['关联平台'] ?? '').toLowerCase().includes(q),
          );
        });
        return { ...g, countries: list };
      })
      .filter((g) => g.countries.length > 0);
  }, [regionGroups, regionFilter, configFilter, query, rowsByCountry]);

  const visibleCountryCodes = useMemo(() => filteredGroups.flatMap((g) => g.countries.map((c) => c.country_code)), [filteredGroups]);
  const configuredCountryCount = useMemo(
    () => dimRegion.filter((c) => (rowsByCountry.get(c.country_code)?.length ?? 0) > 0).length,
    [rowsByCountry],
  );

  /** 明细列表视图过滤后的行 */
  const filteredListRows = useMemo(() => {
    const allowedCc = new Set(visibleCountryCodes);
    const q = query.trim().toLowerCase();
    return draft.rows.filter((r) => {
      if (!allowedCc.has(r['国家'] ?? '')) return false;
      if (!q) return true;
      return (
        countryNameOf(r['国家'] ?? '').toLowerCase().includes(q) ||
        (r['促销名'] ?? '').toLowerCase().includes(q) ||
        (r['关联平台'] ?? '').toLowerCase().includes(q)
      );
    });
  }, [draft.rows, visibleCountryCodes, query]);

  const onSave = async (): Promise<void> => {
    const r = await draft.save(`管理台-大促表（${draft.count} 处）`);
    if (r.ok) {
      message.success(`已保存，备份编号 ${r.backupId ?? '—'}；价格走势的档期带已刷新`);
      await load();
    }
  };

  /** 复制某国档期到目标国家列表（跳过同促销名+同开始日期的已有行，清空跨国不通用平台） */
  const copyPromosToCountries = (fromCc: string, targets: string[]): void => {
    const sourceRows = rowsByCountry.get(fromCc) ?? [];
    if (!sourceRows.length) {
      message.info(`${countryNameOf(fromCc)} 暂无档期可复制`);
      return;
    }
    let added = 0;
    for (const targetCc of targets) {
      if (targetCc === fromCc) continue;
      const existing = new Set((rowsByCountry.get(targetCc) ?? []).map((r) => `${r['促销名']}\u001f${r['开始']}`));
      for (const s of sourceRows) {
        const k = `${s['促销名']}\u001f${s['开始']}`;
        if (existing.has(k)) continue;
        existing.add(k);
        draft.add({ 国家: targetCc, 促销名: s['促销名'], 开始: s['开始'], 结束: s['结束'], 关联平台: '' });
        added += 1;
      }
    }
    if (added > 0) message.success(`已从 ${countryNameOf(fromCc)} 复制 ${added} 条档期到草稿`);
    else message.info('目标国家均已包含相同档期，未新增');
  };

  /** 打开「按节日批量配多国」Drawer */
  const openBatchDrawer = (presetCountries?: ReadonlySet<string>): void => {
    setBatchCountries(presetCountries && presetCountries.size ? new Set(presetCountries) : new Set());
    if (!batchName && !batchStart) {
      const p = FESTIVAL_PRESETS[0];
      setBatchName(p.name);
      setBatchStart(`${year}-${p.startMD}`);
      setBatchEnd(`${year}-${p.endMD}`);
    }
    setBatchOpen(true);
  };

  const applyBatchFestival = (): void => {
    const name = batchName.trim();
    if (!name || !batchStart || !batchEnd) {
      message.warning('请填写促销名与起止日期');
      return;
    }
    if (batchCountries.size === 0) {
      message.warning('请至少勾选一个国家');
      return;
    }
    let added = 0;
    let skipped = 0;
    for (const cc of batchCountries) {
      const exists = (rowsByCountry.get(cc) ?? []).some((r) => (r['促销名'] ?? '').trim() === name && (r['开始'] ?? '') === batchStart);
      if (exists) {
        skipped += 1;
        continue;
      }
      draft.add({ 国家: cc, 促销名: name, 开始: batchStart, 结束: batchEnd, 关联平台: '' });
      added += 1;
    }
    setBatchOpen(false);
    setSelectedCountries(new Set());
    if (added > 0) message.success(`已向 ${added} 个国家下发「${name}」到草稿${skipped ? `（跳过 ${skipped} 个已有相同档期国家）` : ''}`);
    else message.info('所选国家均已存在该档期，未新增');
  };

  const statusOf = (r: TableRow) => {
    const k = rowKeyOf(r);
    const res = draft.results.get(k);
    if (res?.status === 'error') return <Tooltip title={res.reasons.join('；')}><StatusTag tone="error">错误</StatusTag></Tooltip>;
    if (k.startsWith('__new_')) return <StatusTag tone="new">新增</StatusTag>;
    if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">未保存</StatusTag>;
    return null;
  };

  const dateCell = (r: TableRow, col: '开始' | '结束') =>
    canEdit ? (
      <DatePicker
        size="small"
        value={r[col] ? dayjs(r[col]) : null}
        onChange={(d) => draft.edit(rowKeyOf(r), { [col]: d ? d.format('YYYY-MM-DD') : '' })}
        aria-label={col}
        style={{ width: 124 }}
        allowClear={false}
      />
    ) : (
      <span className="tnum">{r[col]}</span>
    );

  const drawerRows = useMemo(
    () => (drawerCountry ? [...(rowsByCountry.get(drawerCountry) ?? [])].sort((a, b) => (a['开始'] < b['开始'] ? -1 : 1)) : []),
    [drawerCountry, rowsByCountry],
  );

  const countriesWithPromos = useMemo(
    () =>
      dimRegion
        .filter((r) => (rowsByCountry.get(r.country_code)?.length ?? 0) > 0)
        .sort((a, b) => a.sort - b.sort)
        .map((r) => ({ value: r.country_code, label: `${r.country_name}（${rowsByCountry.get(r.country_code)?.length ?? 0} 档）` })),
    [rowsByCountry],
  );

  return (
    <AdminProvider>
      <AdminCard
        title="大促档期"
        extra={
          <Space size={space.xs} wrap>
            <Segmented
              size="small"
              aria-label="视图切换"
              value={view}
              onChange={(v) => setView(v as 'gantt' | 'list')}
              options={[
                { label: '全景甘特', value: 'gantt' },
                { label: '明细列表', value: 'list' },
              ]}
            />
            {canEdit && (
              <Button size="small" type="primary" icon={<CalendarOutlined />} onClick={() => openBatchDrawer(selectedCountries)}>
                按节日批量配多国
              </Button>
            )}
            <TableQuickIO table="大促表" canEdit={canEdit} onImported={load} />
          </Space>
        }
      >
        {/* 完整筛选条 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: space.sm,
            flexWrap: 'wrap',
            paddingBottom: space.md,
            marginBottom: space.md,
            borderBottom: `1px solid ${color.hairline}`,
          }}
        >
          <Segmented
            size="small"
            aria-label="地区部筛选"
            value={regionFilter}
            onChange={(v) => setRegionFilter(String(v))}
            options={regionNames.map((n) => ({ label: n, value: n }))}
          />
          <Segmented
            size="small"
            aria-label="配置状态"
            value={configFilter}
            onChange={(v) => setConfigFilter(v as 'all' | 'configured' | 'empty')}
            options={[
              { label: '全部', value: 'all' },
              { label: '已配', value: 'configured' },
              { label: '未配', value: 'empty' },
            ]}
          />
          {view === 'gantt' && (
            <Select
              size="small"
              popupMatchSelectWidth={false}
              aria-label="年份"
              value={year}
              onChange={setYear}
              options={yearOptions}
              style={{ width: 84 }}
            />
          )}
          <Input
            allowClear
            size="small"
            aria-label="搜索大促"
            prefix={<SearchOutlined style={{ color: color.mute }} />}
            placeholder="搜索国家 / 促销名 / 平台"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ width: 180 }}
          />
          <span className="tnum" style={{ marginLeft: 'auto', fontSize: adminFont.note, color: color.mute }}>
            已配 {formatInt(configuredCountryCount)}/{formatInt(dimRegion.length)} 国 · 共 {formatInt(draft.rows.length)} 条档期
          </span>
        </div>

        {/* 多选国家批量操作栏 */}
        {canEdit && view === 'gantt' && selectedCountries.size > 0 && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: space.sm,
              flexWrap: 'wrap',
              padding: `6px ${space.md}px`,
              marginBottom: space.md,
              borderRadius: radius.control,
              background: color.canvasSoft2,
              border: `1px solid ${color.hairline}`,
              fontSize: adminFont.body,
            }}
          >
            <span className="tnum" style={{ color: color.ink, fontWeight: 500 }}>
              已选 {formatInt(selectedCountries.size)} 国
            </span>
            <Button size="small" type="primary" onClick={() => openBatchDrawer(selectedCountries)}>
              向已选 {selectedCountries.size} 国批量下发节日
            </Button>
            <Select
              size="small"
              popupMatchSelectWidth={false}
              value={null}
              placeholder="从某国复制档期…"
              style={{ width: 140 }}
              options={countriesWithPromos}
              onChange={(fromCc: string) => {
                copyPromosToCountries(fromCc, [...selectedCountries]);
                setSelectedCountries(new Set());
              }}
            />
            <Button size="small" type="text" onClick={() => setSelectedCountries(new Set())}>
              取消选择
            </Button>
          </div>
        )}

        {canEdit && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
        {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
        {loadError && <Alert type="error" showIcon message={`大促表读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

        {/* 全景甘特视图（默认） */}
        {view === 'gantt' ? (
          loading ? (
            <p style={{ fontSize: adminFont.body, color: color.mute }}>正在读取大促表…</p>
          ) : filteredGroups.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前筛选条件下没有匹配的国家" />
          ) : (
            <div
              data-testid="promo-gantt"
              style={{
                border: `1px solid ${color.hairline}`,
                borderRadius: radius.control,
                overflowX: 'auto',
                background: color.canvas,
              }}
            >
              <div style={{ minWidth: 920 }}>
                {/* 表头：国家 + 1月..12月 */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '204px 1fr',
                    borderBottom: `1px solid ${color.hairline}`,
                    background: color.canvasSoft,
                    fontSize: adminFont.note,
                    fontWeight: 600,
                    color: color.body,
                  }}
                >
                  <div style={{ padding: `6px ${space.sm}px`, borderRight: `1px solid ${color.hairline}`, display: 'flex', alignItems: 'center', gap: 6 }}>
                    {canEdit && (
                      <Checkbox
                        checked={visibleCountryCodes.length > 0 && visibleCountryCodes.every((c) => selectedCountries.has(c))}
                        indeterminate={
                          visibleCountryCodes.some((c) => selectedCountries.has(c)) &&
                          !visibleCountryCodes.every((c) => selectedCountries.has(c))
                        }
                        aria-label="全选当前筛选国家"
                        onChange={(e) => {
                          setSelectedCountries((prev) => {
                            const next = new Set(prev);
                            for (const c of visibleCountryCodes) {
                              if (e.target.checked) next.add(c);
                              else next.delete(c);
                            }
                            return next;
                          });
                        }}
                      />
                    )}
                    <span>国家（{year} 年）</span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)' }}>
                    {MONTHS.map((m) => (
                      <div
                        key={m}
                        className="tnum"
                        style={{
                          textAlign: 'center',
                          padding: '6px 0',
                          borderRight: m < 12 ? `1px solid ${color.hairline}` : undefined,
                        }}
                      >
                        {m}月
                      </div>
                    ))}
                  </div>
                </div>

                {/* 按地区部分组渲染每个国家 */}
                {filteredGroups.map((group) => (
                  <div key={group.name}>
                    <div
                      style={{
                        padding: `3px ${space.sm}px`,
                        background: color.canvasSoft2,
                        borderBottom: `1px solid ${color.hairline}`,
                        fontSize: adminFont.note,
                        fontWeight: 600,
                        color: color.mute,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                    >
                      <span>
                        {group.name}（<span className="tnum">{group.countries.length}</span> 国）
                      </span>
                    </div>
                    {group.countries.map((c) => {
                      const promos = rowsByCountry.get(c.country_code) ?? [];
                      const { bars, tracks } = layoutGanttBars(promos, year, draft.dirtyKeys);
                      const trackHeight = 22;
                      const rowHeight = Math.max(30, tracks * trackHeight + 8);
                      const checked = selectedCountries.has(c.country_code);
                      return (
                        <div
                          key={c.country_code}
                          className="lpl-gantt-row"
                          data-testid={`promo-country-row-${c.country_code}`}
                          onClick={() => setDrawerCountry(c.country_code)}
                          style={{
                            display: 'grid',
                            gridTemplateColumns: '204px 1fr',
                            borderBottom: `1px solid ${color.hairline}`,
                            cursor: 'pointer',
                            minHeight: rowHeight,
                          }}
                        >
                          {/* 左列：复选框 + 中文国家名 + 档期数 */}
                          <div
                            style={{
                              padding: `4px ${space.sm}px`,
                              borderRight: `1px solid ${color.hairline}`,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              minWidth: 0,
                            }}
                          >
                            {canEdit && (
                              <Checkbox
                                checked={checked}
                                aria-label={`选择国家 ${c.country_name}`}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  setSelectedCountries((prev) => {
                                    const next = new Set(prev);
                                    if (e.target.checked) next.add(c.country_code);
                                    else next.delete(c.country_code);
                                    return next;
                                  });
                                }}
                              />
                            )}
                            <span style={{ fontSize: adminFont.body, fontWeight: 500, color: color.ink, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                              {c.country_name}
                            </span>
                            {promos.length > 0 ? (
                              <span className="tnum" style={{ fontSize: adminFont.note, color: selectSoftInk, background: selectSoft, borderRadius: radius.pill, padding: '0 6px', lineHeight: '18px', flexShrink: 0 }}>
                                {promos.length} 档
                              </span>
                            ) : (
                              <span style={{ fontSize: adminFont.note, color: color.mute, flexShrink: 0 }}>未配</span>
                            )}
                          </div>

                          {/* 右侧 12 月时间轨 */}
                          <div style={{ position: 'relative', minHeight: rowHeight }}>
                            {/* 月份网格底线 */}
                            <div
                              aria-hidden
                              style={{
                                position: 'absolute',
                                inset: 0,
                                display: 'grid',
                                gridTemplateColumns: 'repeat(12, 1fr)',
                                pointerEvents: 'none',
                              }}
                            >
                              {MONTHS.map((m) => (
                                <div key={m} style={{ borderRight: m < 12 ? `1px solid ${color.hairline}` : undefined }} />
                              ))}
                            </div>

                            {/* 大促色条 */}
                            {bars.map((b) => (
                              <Tooltip
                                key={b.key}
                                title={
                                  <div style={{ fontSize: adminFont.note }}>
                                    <div style={{ fontWeight: 600 }}>{b.row['促销名'] || '（未命名）'}</div>
                                    <div className="tnum">
                                      {b.row['开始']} ~ {b.row['结束']}
                                    </div>
                                    <div>平台：{b.row['关联平台'] || '全部平台'}</div>
                                  </div>
                                }
                              >
                                <div
                                  style={{
                                    position: 'absolute',
                                    left: `${b.leftPct}%`,
                                    width: `${b.widthPct}%`,
                                    top: 4 + b.track * trackHeight,
                                    height: 18,
                                    borderRadius: 4,
                                    background: b.dirty ? color.warningSoft : selectSoft,
                                    border: `1px solid ${b.dirty ? color.warning : selectAccent}`,
                                    color: b.dirty ? color.warningInk : selectSoftInk,
                                    fontSize: adminFont.note,
                                    lineHeight: '16px',
                                    padding: '0 5px',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {b.row['促销名'] || '未命名'}
                                </div>
                              </Tooltip>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          )
        ) : (
          /* 明细列表视图 */
          <>
            {canEdit && (
              <div style={{ marginBottom: space.sm, display: 'flex', justifyContent: 'flex-end' }}>
                <Button
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={() => draft.add({ 国家: countries[0]?.value ?? '', 促销名: '', 开始: `${year}-11-20`, 结束: `${year}-11-30`, 关联平台: '' })}
                >
                  新增一条档期
                </Button>
              </div>
            )}
            <Table<TableRow>
              className="lpl-admin-table"
              size="small"
              loading={loading}
              rowKey={rowKeyOf}
              dataSource={filteredListRows}
              pagination={{ defaultPageSize: 100, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {t} 行</span> }}
              rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
              locale={{ emptyText: '当前筛选条件下没有大促档期' }}
              columns={[
                {
                  title: '国家',
                  dataIndex: '国家',
                  width: 120,
                  render: (v: string, r) =>
                    canEdit ? (
                      <Select
                        size="small"
                        value={v}
                        options={countries}
                        onChange={(cc) => draft.edit(rowKeyOf(r), { 国家: cc, 关联平台: '' })}
                        style={{ width: 112 }}
                        aria-label="国家"
                        showSearch
                        optionFilterProp="label"
                      />
                    ) : (
                      countryNameOf(v)
                    ),
                },
                {
                  title: '促销名',
                  dataIndex: '促销名',
                  width: 196,
                  render: (v: string, r) => (canEdit ? <Input size="small" value={v} onChange={(e) => draft.edit(rowKeyOf(r), { 促销名: e.target.value })} aria-label="促销名" /> : v),
                },
                { title: '开始', dataIndex: '开始', width: 138, render: (_: string, r) => dateCell(r, '开始') },
                { title: '结束', dataIndex: '结束', width: 138, render: (_: string, r) => dateCell(r, '结束') },
                {
                  title: '关联平台',
                  dataIndex: '关联平台',
                  render: (v: string, r) => {
                    const list = (v || '').split(PLAT_SEP).map((x) => x.trim()).filter(Boolean);
                    if (!canEdit) return list.join('、') || '全部平台';
                    const opts = [...new Set([...platformsOf(r['国家'], dimChannel), ...list])].map((p) => ({ value: p, label: p }));
                    return (
                      <Select
                        size="small"
                        mode="multiple"
                        value={list}
                        options={opts}
                        placeholder="不选 = 全部平台"
                        onChange={(vals: string[]) => draft.edit(rowKeyOf(r), { 关联平台: vals.join(PLAT_SEP) })}
                        style={{ width: '100%', minWidth: 180 }}
                        aria-label="关联平台"
                      />
                    );
                  },
                },
                { title: '状态', key: 'st', width: 72, render: (_: unknown, r) => statusOf(r) },
                ...(canEdit
                  ? [
                      {
                        title: '操作',
                        key: 'op',
                        width: 56,
                        render: (_: unknown, r: TableRow) => <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="删除" onClick={() => draft.remove(rowKeyOf(r))} />,
                      },
                    ]
                  : []),
              ]}
            />
          </>
        )}

        <p style={{ margin: `${space.sm}px 0 0`, fontSize: adminFont.note, color: color.mute }}>
          点击任意国家行可进入该国大促维护抽屉；价格走势的档期带读这张表，保存后立即刷新。
        </p>
      </AdminCard>

      {/* 单国编辑抽屉（不含国家列，专注该国档期） */}
      <Drawer
        open={drawerCountry != null}
        onClose={() => {
          setDrawerCountry(null);
          setCopyFromCountry(null);
        }}
        width={460}
        destroyOnHidden
        title={drawerCountry ? `${countryNameOf(drawerCountry)} · 大促档期（${drawerRows.length} 档）` : ''}
        extra={
          canEdit && drawerCountry ? (
            <Button
              size="small"
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => draft.add({ 国家: drawerCountry, 促销名: '', 开始: `${year}-11-20`, 结束: `${year}-11-30`, 关联平台: '' })}
            >
              新增一条档期
            </Button>
          ) : null
        }
      >
        {drawerCountry && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
            {canEdit && countriesWithPromos.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: space.sm,
                  padding: `${space.sm}px ${space.md}px`,
                  borderRadius: radius.control,
                  background: color.canvasSoft,
                  border: `1px solid ${color.hairline}`,
                }}
              >
                <CopyOutlined style={{ color: color.mute }} />
                <Select
                  size="small"
                  value={copyFromCountry}
                  onChange={setCopyFromCountry}
                  placeholder="从其他国家复制档期…"
                  options={countriesWithPromos.filter((o) => o.value !== drawerCountry)}
                  style={{ flex: 1 }}
                  showSearch
                  optionFilterProp="label"
                />
                <Button
                  size="small"
                  disabled={!copyFromCountry}
                  onClick={() => {
                    if (copyFromCountry) {
                      copyPromosToCountries(copyFromCountry, [drawerCountry]);
                      setCopyFromCountry(null);
                    }
                  }}
                >
                  复制
                </Button>
              </div>
            )}

            {drawerRows.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`${countryNameOf(drawerCountry)} 尚未配置大促档期`} />
            ) : (
              drawerRows.map((r) => {
                const k = rowKeyOf(r);
                const list = (r['关联平台'] || '').split(PLAT_SEP).map((x) => x.trim()).filter(Boolean);
                const platOpts = [...new Set([...platformsOf(drawerCountry, dimChannel), ...list])].map((p) => ({ value: p, label: p }));
                return (
                  <div
                    key={k}
                    style={{
                      padding: space.md,
                      borderRadius: radius.control,
                      border: `1px solid ${draft.dirtyKeys.has(k) ? selectAccent : color.hairline}`,
                      background: color.canvas,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: space.sm,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: space.sm }}>
                      {canEdit ? (
                        <Input
                          size="small"
                          value={r['促销名']}
                          placeholder="输入促销名称（如 Black Friday）"
                          onChange={(e) => draft.edit(k, { 促销名: e.target.value })}
                          style={{ flex: 1 }}
                        />
                      ) : (
                        <span style={{ flex: 1, fontWeight: 500, color: color.ink }}>{r['促销名']}</span>
                      )}
                      {statusOf(r)}
                      {canEdit && (
                        <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="删除档期" onClick={() => draft.remove(k)} />
                      )}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.sm }}>
                      <div>
                        <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 2 }}>开始日期</div>
                        {dateCell(r, '开始')}
                      </div>
                      <div>
                        <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 2 }}>结束日期</div>
                        {dateCell(r, '结束')}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 2 }}>关联平台（留空 = 该国全部平台）</div>
                      {canEdit ? (
                        <Select
                          size="small"
                          mode="multiple"
                          value={list}
                          options={platOpts}
                          placeholder="不选 = 全部平台"
                          onChange={(vals: string[]) => draft.edit(k, { 关联平台: vals.join(PLAT_SEP) })}
                          style={{ width: '100%' }}
                        />
                      ) : (
                        <span style={{ fontSize: adminFont.body, color: color.body }}>{list.join('、') || '全部平台'}</span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </Drawer>

      {/* 按节日批量下发 Drawer */}
      <Drawer
        open={batchOpen}
        onClose={() => setBatchOpen(false)}
        width={480}
        destroyOnHidden
        title="按节日批量配多国"
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="tnum" style={{ fontSize: adminFont.body, color: color.mute }}>
              将写入 {formatInt(batchCountries.size)} 个国家到草稿
            </span>
            <Space size={space.sm}>
              <Button size="small" onClick={() => setBatchOpen(false)}>
                取消
              </Button>
              <Button size="small" type="primary" onClick={applyBatchFestival} disabled={!batchName.trim() || !batchStart || !batchEnd || batchCountries.size === 0}>
                写入草稿
              </Button>
            </Space>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: space.md }}>
          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 6 }}>常用节日模板（点击自动填充名称与日期）</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {FESTIVAL_PRESETS.map((p) => {
                const active = batchName === p.name;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setBatchName(p.name);
                      setBatchStart(`${year}-${p.startMD}`);
                      setBatchEnd(`${year}-${p.endMD}`);
                    }}
                    style={{
                      height: 24,
                      padding: '0 8px',
                      borderRadius: radius.control,
                      border: `1px solid ${active ? selectAccent : color.hairline}`,
                      background: active ? selectSoft : color.canvas,
                      color: active ? selectSoftInk : color.body,
                      fontSize: adminFont.note,
                      cursor: 'pointer',
                    }}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>促销名称</div>
            <Input size="small" value={batchName} onChange={(e) => setBatchName(e.target.value)} placeholder="如 Black Friday / 斋月大促" />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: space.sm }}>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>开始日期</div>
              <DatePicker
                size="small"
                style={{ width: '100%' }}
                value={batchStart ? dayjs(batchStart) : null}
                onChange={(d) => setBatchStart(d ? d.format('YYYY-MM-DD') : '')}
              />
            </div>
            <div>
              <div style={{ fontSize: adminFont.note, color: color.mute, marginBottom: 4 }}>结束日期</div>
              <DatePicker
                size="small"
                style={{ width: '100%' }}
                value={batchEnd ? dayjs(batchEnd) : null}
                onChange={(d) => setBatchEnd(d ? d.format('YYYY-MM-DD') : '')}
              />
            </div>
          </div>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <span style={{ fontSize: adminFont.note, color: color.mute }}>选择下发国家（按地区部分组）</span>
              <Space size={4}>
                <Button size="small" type="link" style={{ padding: '0 4px', fontSize: adminFont.note }} onClick={() => setBatchCountries(new Set(dimRegion.map((r) => r.country_code)))}>
                  全选
                </Button>
                <Button
                  size="small"
                  type="link"
                  style={{ padding: '0 4px', fontSize: adminFont.note }}
                  onClick={() => setBatchCountries(new Set(dimRegion.filter((r) => (rowsByCountry.get(r.country_code)?.length ?? 0) === 0).map((r) => r.country_code)))}
                >
                  只选未配国家
                </Button>
                <Button size="small" type="link" style={{ padding: '0 4px', fontSize: adminFont.note }} onClick={() => setBatchCountries(new Set())}>
                  清空
                </Button>
              </Space>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
              {regionGroups.map((g) => {
                const codes = g.countries.map((c) => c.country_code);
                const allIn = codes.length > 0 && codes.every((c) => batchCountries.has(c));
                return (
                  <div
                    key={g.name}
                    style={{
                      padding: space.sm,
                      borderRadius: radius.control,
                      border: `1px solid ${color.hairline}`,
                      background: color.canvasSoft,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                      <span style={{ fontSize: adminFont.note, fontWeight: 600, color: color.body }}>{g.name}</span>
                      <Button
                        size="small"
                        type="text"
                        style={{ fontSize: adminFont.note, height: 20, padding: '0 6px' }}
                        onClick={() => {
                          setBatchCountries((prev) => {
                            const next = new Set(prev);
                            for (const c of codes) {
                              if (allIn) next.delete(c);
                              else next.add(c);
                            }
                            return next;
                          });
                        }}
                      >
                        {allIn ? '取消整地区部' : '+ 选中整地区部'}
                      </Button>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {g.countries.map((c) => {
                        const on = batchCountries.has(c.country_code);
                        const empty = (rowsByCountry.get(c.country_code)?.length ?? 0) === 0;
                        return (
                          <button
                            key={c.country_code}
                            type="button"
                            onClick={() => {
                              setBatchCountries((prev) => {
                                const next = new Set(prev);
                                if (next.has(c.country_code)) next.delete(c.country_code);
                                else next.add(c.country_code);
                                return next;
                              });
                            }}
                            style={{
                              height: 24,
                              padding: '0 8px',
                              borderRadius: radius.control,
                              border: `1px solid ${on ? selectAccent : color.hairline}`,
                              background: on ? selectSoft : color.canvas,
                              color: on ? selectSoftInk : color.ink,
                              fontSize: adminFont.note,
                              cursor: 'pointer',
                            }}
                          >
                            {c.country_name}
                            {empty ? <span style={{ color: color.mute, marginLeft: 3 }}>未配</span> : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </Drawer>
    </AdminProvider>
  );
}
