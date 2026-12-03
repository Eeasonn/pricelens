// ============================================================
// 数据管理台 · 国家与基础表（Direction B · 补齐全部 11 张系统表的界面配置）：
//  · 国家默认平台（默认）：新增国家（如 CN / 中国 / 中国区 / CNY / 京东）、行内编辑默认平台与
//    各产业默认主品、区域与关键词筛选，保存即时刷新前端数据包。
//  · 档位阶梯：产业筛选 + 行内编辑档位与美元分界点 + 新增。
//  · 时间匹配：年份筛选 + 搜索 + 行内编辑周/起止日/月/季 + 新增。
//  · 链接运营表：国家 / 产业 / 平台 / 搜索筛选 + 分页浏览 + 可点外链。
//  · 销量表：国家 / 产业 / 周 / 搜索筛选 + 分页浏览。
// 全部子页挂载 TableQuickIO，严格遵循 DESIGN.md（12/13/11 字号、tnum 非等宽、中文国家名、无行ID列）。
// ============================================================
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Input, Segmented, Select, Space, Table, Tooltip } from 'antd';
import { DeleteOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { fetchAllRows, queryTable, type QueryParams, type TableRow } from '../../data/adminApi';
import { brandLabelOf } from '../../components/BrandMark';
import { confirmLeave } from '../../state/PageContext';
import { color, space } from '../../theme/tokens';
import {
  AdminCard,
  AdminProvider,
  DirtyBar,
  ExtLink,
  StatusTag,
  adminFont,
  countryNameOf,
  countryOptions,
  dirtyRowClass,
  errorRowClass,
  formatInt,
  numStyle,
  weekLabel,
} from './adminUi';
import { rowKeyOf, useDraftRows } from './useDraftRows';
import TableQuickIO from './TableQuickIO';

type MasterTab = '国家默认平台' | '档位阶梯' | '时间匹配' | '链接运营表' | '销量表';

const MASTER_TABS: MasterTab[] = ['国家默认平台', '档位阶梯', '时间匹配', '链接运营表', '销量表'];
const INDUSTRIES = ['手机', '平板', '穿戴', '音频', 'IoT', 'PC'];
const MAIN_MODEL_COLS = ['默认主品·手机', '默认主品·平板', '默认主品·穿戴', '默认主品·音频', '默认主品·IoT', '默认主品·PC'] as const;

function statusTagOf(draft: ReturnType<typeof useDraftRows>, r: TableRow) {
  const k = rowKeyOf(r);
  const res = draft.results.get(k);
  if (res?.status === 'error') return <Tooltip title={res.reasons.join('；')}><StatusTag tone="error">错误</StatusTag></Tooltip>;
  if (k.startsWith('__new_')) return <StatusTag tone="new">新增</StatusTag>;
  if (draft.dirtyKeys.has(k)) return <StatusTag tone="dirty">未保存</StatusTag>;
  return null;
}

/** 1. 国家默认平台（可新增国家与行内编辑，保存即刷新前端） */
function CountryPlatformTab({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [regionFilter, setRegionFilter] = useState<string>('');
  const [query, setQuery] = useState('');
  const draft = useDraftRows('国家默认平台');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('国家默认平台');
      draft.setBase(r.rows);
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

  const regions = useMemo(() => [...new Set(draft.rows.map((r) => (r['区域'] ?? '').trim()).filter(Boolean))], [draft.rows]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return draft.rows.filter((r) => {
      if (regionFilter && (r['区域'] ?? '').trim() !== regionFilter) return false;
      if (!q) return true;
      return Object.entries(r).some(([k, v]) => k !== '行ID' && (v ?? '').toLowerCase().includes(q));
    });
  }, [draft.rows, regionFilter, query]);

  const onSave = async (): Promise<void> => {
    const r = await draft.save(`管理台-国家默认平台（${draft.count} 处）`);
    if (r.ok) {
      message.success(`已保存，备份编号 ${r.backupId ?? '—'}；国家与默认平台已实时生效`);
      await load();
    }
  };

  const addCountry = (): void => {
    draft.add({
      国家编码: '',
      国家名: '',
      区域: regionFilter || '',
      币种: '',
      默认平台: '',
      '默认主品·手机': '',
      '默认主品·平板': '',
      '默认主品·穿戴': '',
      '默认主品·音频': '',
      '默认主品·IoT': '',
      '默认主品·PC': '',
    });
  };

  const textCol = (title: string, col: string, width: number, placeholder = '') => ({
    title,
    dataIndex: col,
    width,
    render: (v: string, r: TableRow) =>
      canEdit ? (
        <Input size="small" value={v} placeholder={placeholder} onChange={(e) => draft.edit(rowKeyOf(r), { [col]: e.target.value })} aria-label={title} />
      ) : (
        <span>{v || '—'}</span>
      ),
  });

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap', marginBottom: space.md }}>
        <Select
          size="small"
          popupMatchSelectWidth={false}
          aria-label="区域筛选"
          value={regionFilter}
          onChange={setRegionFilter}
          style={{ width: 98 }}
          options={[{ value: '', label: '全部区域' }, ...regions.map((x) => ({ value: x, label: x }))]}
        />
        <Input
          allowClear
          size="small"
          aria-label="搜索国家配置"
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索国家编码 / 国家名 / 平台 / 默认主品"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: 220 }}
        />
        <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
          共 {formatInt(shown.length)} / {formatInt(draft.rows.length)} 国
        </span>
        <span style={{ flex: 1 }} />
        <Space size={space.xs}>
          {canEdit && (
            <Button size="small" type="primary" icon={<PlusOutlined />} onClick={addCountry}>
              新增国家
            </Button>
          )}
          <TableQuickIO table="国家默认平台" canEdit={canEdit} onImported={load} />
        </Space>
      </div>

      {canEdit && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
      {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
      {loadError && <Alert type="error" showIcon message={`国家默认平台读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

      <Table<TableRow>
        className="lpl-admin-table"
        size="small"
        loading={loading}
        rowKey={rowKeyOf}
        dataSource={shown}
        scroll={{ x: 1480 }}
        pagination={false}
        rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
        columns={[
          { ...textCol('国家编码', '国家编码', 92, '如 CN'), fixed: 'left' as const },
          { ...textCol('国家名', '国家名', 108, '如 中国'), fixed: 'left' as const },
          textCol('区域', '区域', 108, '如 中国区'),
          textCol('币种', '币种', 84, '如 CNY'),
          textCol('默认平台', '默认平台', 132, '如 京东'),
          ...MAIN_MODEL_COLS.map((c) => textCol(c.replace('默认主品·', '主品·'), c, 136)),
          { title: '状态', key: 'st', width: 72, render: (_: unknown, r) => statusTagOf(draft, r) },
          ...(canEdit
            ? [
                {
                  title: '操作',
                  key: 'op',
                  width: 56,
                  fixed: 'right' as const,
                  render: (_: unknown, r: TableRow) => <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="删除" onClick={() => draft.remove(rowKeyOf(r))} />,
                },
              ]
            : []),
        ]}
      />
      <p style={{ margin: `${space.sm}px 0 0`, fontSize: adminFont.note, color: color.mute }}>
        支持直接新增国家（如 CN / 中国 / 中国区 / CNY / 京东）并配置各产业默认主品；保存后全站筛选器与默认锚点立即刷新。
      </p>
    </div>
  );
}

/** 2. 档位阶梯（按产业维护美元分界点） */
function TierLadderTab({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [industryFilter, setIndustryFilter] = useState<string>('');
  const draft = useDraftRows('档位阶梯');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('档位阶梯');
      draft.setBase(r.rows);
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

  const shown = useMemo(
    () => (industryFilter ? draft.rows.filter((r) => (r['产业'] ?? '') === industryFilter) : draft.rows),
    [draft.rows, industryFilter],
  );

  const onSave = async (): Promise<void> => {
    const r = await draft.save(`管理台-档位阶梯（${draft.count} 处）`);
    if (r.ok) {
      message.success(`已保存，备份编号 ${r.backupId ?? '—'}；价格档位阶梯已刷新`);
      await load();
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap', marginBottom: space.md }}>
        <Segmented
          size="small"
          aria-label="产业筛选"
          value={industryFilter}
          onChange={(v) => setIndustryFilter(String(v))}
          options={[{ label: '全部', value: '' }, ...INDUSTRIES.map((x) => ({ label: x, value: x }))]}
        />
        <span style={{ flex: 1 }} />
        <Space size={space.xs}>
          {canEdit && (
            <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => draft.add({ 产业: industryFilter || '手机', 档位: '', '分界点(美元)': '' })}>
              新增档位
            </Button>
          )}
          <TableQuickIO table="档位阶梯" canEdit={canEdit} onImported={load} />
        </Space>
      </div>

      {canEdit && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
      {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
      {loadError && <Alert type="error" showIcon message={`档位阶梯读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

      <Table<TableRow>
        className="lpl-admin-table"
        size="small"
        loading={loading}
        rowKey={rowKeyOf}
        dataSource={shown}
        pagination={false}
        rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
        columns={[
          {
            title: '产业',
            dataIndex: '产业',
            width: 120,
            render: (v: string, r) =>
              canEdit ? (
                <Select
                  size="small"
                  value={v}
                  options={INDUSTRIES.map((x) => ({ value: x, label: x }))}
                  onChange={(val) => draft.edit(rowKeyOf(r), { 产业: val })}
                  style={{ width: 100 }}
                  aria-label="产业"
                />
              ) : (
                v
              ),
          },
          {
            title: '档位',
            dataIndex: '档位',
            width: 240,
            render: (v: string, r) => (canEdit ? <Input size="small" value={v} onChange={(e) => draft.edit(rowKeyOf(r), { 档位: e.target.value })} aria-label="档位" /> : v),
          },
          {
            title: '分界点（美元）',
            dataIndex: '分界点(美元)',
            render: (v: string, r) =>
              canEdit ? (
                <Input size="small" value={v} onChange={(e) => draft.edit(rowKeyOf(r), { '分界点(美元)': e.target.value })} aria-label="分界点(美元)" />
              ) : (
                <span className="tnum">{v}</span>
              ),
          },
          { title: '状态', key: 'st', width: 72, render: (_: unknown, r) => statusTagOf(draft, r) },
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
      <p style={{ margin: `${space.sm}px 0 0`, fontSize: adminFont.note, color: color.mute }}>
        按产业定义美元价位档位及分界点，决定价格走势 Y 轴档位带与按档位自动对标口径。
      </p>
    </div>
  );
}

/** 3. 时间匹配（周 / 起止日 / 月 / 季） */
function TimeMappingTab({ canEdit }: { canEdit: boolean }) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [yearFilter, setYearFilter] = useState<string>('');
  const [query, setQuery] = useState('');
  const draft = useDraftRows('时间匹配');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchAllRows('时间匹配');
      draft.setBase([...r.rows].sort((a, b) => (b['周'] ?? '').localeCompare(a['周'] ?? '')));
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

  const years = useMemo(
    () => [...new Set(draft.rows.map((r) => (r['周'] ?? '').slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))].sort((a, b) => b.localeCompare(a)),
    [draft.rows],
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return draft.rows.filter((r) => {
      if (yearFilter && !(r['周'] ?? '').startsWith(yearFilter)) return false;
      if (!q) return true;
      return (
        (r['周'] ?? '').toLowerCase().includes(q) ||
        (r['月'] ?? '').toLowerCase().includes(q) ||
        (r['季'] ?? '').toLowerCase().includes(q) ||
        (r['起始日(周一)'] ?? '').toLowerCase().includes(q) ||
        (r['结束日(周日)'] ?? '').toLowerCase().includes(q)
      );
    });
  }, [draft.rows, yearFilter, query]);

  const onSave = async (): Promise<void> => {
    const r = await draft.save(`管理台-时间匹配（${draft.count} 处）`);
    if (r.ok) {
      message.success(`已保存，备份编号 ${r.backupId ?? '—'}；周/月/季时间轴已刷新`);
      await load();
    }
  };

  const editCell = (col: string, width: number, placeholder = '') => ({
    title: col,
    dataIndex: col,
    width,
    render: (v: string, r: TableRow) =>
      canEdit ? (
        <Input size="small" value={v} placeholder={placeholder} onChange={(e) => draft.edit(rowKeyOf(r), { [col]: e.target.value })} aria-label={col} />
      ) : (
        <span className="tnum">{v}</span>
      ),
  });

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap', marginBottom: space.md }}>
        <Select
          size="small"
          popupMatchSelectWidth={false}
          aria-label="年份筛选"
          value={yearFilter}
          onChange={setYearFilter}
          style={{ width: 92 }}
          options={[{ value: '', label: '全部年份' }, ...years.map((y) => ({ value: y, label: `${y} 年` }))]}
        />
        <Input
          allowClear
          size="small"
          aria-label="搜索周次"
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索周次（如 2026W48）/ 月 / 季 / 日期"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: 220 }}
        />
        <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>
          共 {formatInt(shown.length)} 周
        </span>
        <span style={{ flex: 1 }} />
        <Space size={space.xs}>
          {canEdit && (
            <Button
              size="small"
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => draft.add({ 周: '', '起始日(周一)': '', '结束日(周日)': '', 月: '', 季: '' })}
            >
              新增周次
            </Button>
          )}
          <TableQuickIO table="时间匹配" canEdit={canEdit} onImported={load} />
        </Space>
      </div>

      {canEdit && <DirtyBar count={draft.count} saving={draft.saving} onSave={() => void onSave()} onDiscard={draft.discard} />}
      {draft.error && <Alert type="error" showIcon message={draft.error} style={{ marginBottom: space.md }} />}
      {loadError && <Alert type="error" showIcon message={`时间匹配读取失败：${loadError}`} style={{ marginBottom: space.md }} />}

      <Table<TableRow>
        className="lpl-admin-table"
        size="small"
        loading={loading}
        rowKey={rowKeyOf}
        dataSource={shown}
        pagination={{ defaultPageSize: 50, showSizeChanger: false, showTotal: (t) => <span className="tnum">共 {t} 周</span> }}
        rowClassName={(r) => (draft.results.get(rowKeyOf(r))?.status === 'error' ? errorRowClass : draft.dirtyKeys.has(rowKeyOf(r)) ? dirtyRowClass : '')}
        columns={[
          editCell('周', 120, '2026W53'),
          editCell('起始日(周一)', 140, '2026-12-28'),
          editCell('结束日(周日)', 140, '2027-01-03'),
          editCell('月', 110, '2026-12'),
          editCell('季', 110, '2026Q4'),
          { title: '状态', key: 'st', width: 72, render: (_: unknown, r) => statusTagOf(draft, r) },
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
    </div>
  );
}

/** 4. 链接运营表（分页筛选浏览 + 快捷导入导出） */
function LinkOpsTab({ canEdit }: { canEdit: boolean }) {
  const [country, setCountry] = useState('');
  const [industry, setIndustry] = useState('');
  const [platform, setPlatform] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<TableRow[]>([]);
  const [total, setTotal] = useState(0);

  const countries = useMemo(() => countryOptions(), []);
  const pageSize = 50;

  const queryParams: QueryParams = useMemo(() => {
    const filters: Record<string, string> = {};
    if (country) filters['国家'] = country;
    if (industry) filters['产业'] = industry;
    if (platform.trim()) filters['平台'] = platform.trim();
    return {
      filters,
      q: q.trim() || undefined,
      offset: (page - 1) * pageSize,
      limit: pageSize,
    };
  }, [country, industry, platform, q, page]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await queryTable('链接运营表', queryParams);
      setRows(r.rows);
      setTotal(r.total);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [queryParams]);

  useEffect(() => {
    void load();
  }, [load]);

  const linkCols = ['链接1', '链接2', '链接3', '链接4', '链接5', '链接6', '链接7', '链接8', '链接9', '链接10', '链接11', '链接12'];

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap', marginBottom: space.md }}>
        <Select
          size="small"
          popupMatchSelectWidth={false}
          aria-label="国家筛选"
          value={country}
          onChange={(v) => {
            setCountry(v);
            setPage(1);
          }}
          style={{ width: 104 }}
          showSearch
          optionFilterProp="label"
          options={[{ value: '', label: '全部国家' }, ...countries]}
        />
        <Select
          size="small"
          popupMatchSelectWidth={false}
          aria-label="产业筛选"
          value={industry}
          onChange={(v) => {
            setIndustry(v);
            setPage(1);
          }}
          style={{ width: 86 }}
          options={[{ value: '', label: '全部产业' }, ...INDUSTRIES.map((x) => ({ value: x, label: x }))]}
        />
        <Input
          allowClear
          size="small"
          aria-label="平台精确筛选"
          placeholder="平台精确名"
          value={platform}
          onChange={(e) => {
            setPlatform(e.target.value);
            setPage(1);
          }}
          style={{ width: 112 }}
        />
        <Input
          allowClear
          size="small"
          aria-label="搜索链接运营表"
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索品牌 / 型号 / 链接"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          style={{ width: 186 }}
        />
        <span style={{ flex: 1 }} />
        <TableQuickIO table="链接运营表" canEdit={canEdit} filteredQuery={queryParams} onImported={load} />
      </div>

      {error && <Alert type="error" showIcon message={`链接运营表读取失败：${error}`} style={{ marginBottom: space.md }} />}

      <Table<TableRow>
        className="lpl-admin-table"
        size="small"
        loading={loading}
        rowKey={(r, i) => r['行ID'] || `${r['国家']}-${r['平台']}-${r['型号']}-${i}`}
        dataSource={rows}
        scroll={{ x: 1080 }}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: false,
          onChange: setPage,
          showTotal: (t) => <span className="tnum">共 {formatInt(t)} 行</span>,
        }}
        columns={[
          { title: '国家', dataIndex: '国家', width: 96, render: (v: string) => countryNameOf(v) },
          { title: '产业', dataIndex: '产业', width: 72 },
          { title: '平台', dataIndex: '平台', width: 120, ellipsis: true },
          { title: '品牌', dataIndex: '品牌', width: 96, render: (v: string) => brandLabelOf(v) },
          { title: '型号', dataIndex: '型号', width: 180, ellipsis: true },
          {
            title: '配置',
            key: 'cfg',
            width: 140,
            ellipsis: true,
            render: (_: unknown, r) => [r['配置1'], r['配置2'], r['次要配置·网络制式'], r['次要配置·材质']].filter(Boolean).join(' · ') || '—',
          },
          {
            title: '监控链接',
            key: 'links',
            render: (_: unknown, r) => {
              const urls = linkCols.map((c) => (r[c] ?? '').trim()).filter(Boolean);
              if (!urls.length) return <span style={{ color: color.mute }}>无链接</span>;
              return (
                <Space size={6} wrap>
                  {urls.slice(0, 3).map((u, idx) => (
                    <ExtLink key={u} href={u} title={u}>
                      链接{idx + 1}
                    </ExtLink>
                  ))}
                  {urls.length > 3 && <span className="tnum" style={{ fontSize: adminFont.note, color: color.mute }}>+{urls.length - 3}</span>}
                </Space>
              );
            },
          },
          {
            title: '采集行数',
            dataIndex: '采集行数',
            width: 84,
            align: 'right',
            render: (v: string) => <span className="tnum" style={numStyle}>{v ? formatInt(Number(v) || 0) : '0'}</span>,
          },
        ]}
      />
    </div>
  );
}

/** 5. 销量表（分页筛选浏览 + 快捷导入导出） */
function SalesTab({ canEdit }: { canEdit: boolean }) {
  const [country, setCountry] = useState('');
  const [industry, setIndustry] = useState('');
  const [week, setWeek] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<TableRow[]>([]);
  const [total, setTotal] = useState(0);

  const countries = useMemo(() => countryOptions(), []);
  const pageSize = 50;

  const queryParams: QueryParams = useMemo(() => {
    const filters: Record<string, string> = {};
    if (country) filters['国家'] = country;
    if (industry) filters['产业'] = industry;
    if (week.trim()) filters['周'] = week.trim();
    return {
      filters,
      q: q.trim() || undefined,
      sort: '周',
      desc: true,
      offset: (page - 1) * pageSize,
      limit: pageSize,
    };
  }, [country, industry, week, q, page]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await queryTable('销量表', queryParams);
      setRows(r.rows);
      setTotal(r.total);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [queryParams]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: space.sm, flexWrap: 'wrap', marginBottom: space.md }}>
        <Select
          size="small"
          popupMatchSelectWidth={false}
          aria-label="国家筛选"
          value={country}
          onChange={(v) => {
            setCountry(v);
            setPage(1);
          }}
          style={{ width: 104 }}
          showSearch
          optionFilterProp="label"
          options={[{ value: '', label: '全部国家' }, ...countries]}
        />
        <Select
          size="small"
          popupMatchSelectWidth={false}
          aria-label="产业筛选"
          value={industry}
          onChange={(v) => {
            setIndustry(v);
            setPage(1);
          }}
          style={{ width: 86 }}
          options={[{ value: '', label: '全部产业' }, ...INDUSTRIES.map((x) => ({ value: x, label: x }))]}
        />
        <Input
          allowClear
          size="small"
          aria-label="周筛选"
          placeholder="周（如 2026W48）"
          value={week}
          onChange={(e) => {
            setWeek(e.target.value);
            setPage(1);
          }}
          style={{ width: 132 }}
        />
        <Input
          allowClear
          size="small"
          aria-label="搜索销量表"
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索品牌 / 型号 / 来源"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          style={{ width: 208 }}
        />
        <span style={{ flex: 1 }} />
        <TableQuickIO table="销量表" canEdit={canEdit} filteredQuery={queryParams} onImported={load} />
      </div>

      {error && <Alert type="error" showIcon message={`销量表读取失败：${error}`} style={{ marginBottom: space.md }} />}

      <Table<TableRow>
        className="lpl-admin-table"
        size="small"
        loading={loading}
        rowKey={(r, i) => r['行ID'] || `${r['周']}-${r['国家']}-${r['型号']}-${i}`}
        dataSource={rows}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: false,
          onChange: setPage,
          showTotal: (t) => <span className="tnum">共 {formatInt(t)} 行</span>,
        }}
        columns={[
          { title: '周', dataIndex: '周', width: 96, render: (v: string) => <span className="tnum">{weekLabel(v)}</span> },
          { title: '国家', dataIndex: '国家', width: 100, render: (v: string) => countryNameOf(v) },
          { title: '产业', dataIndex: '产业', width: 72 },
          { title: '品牌', dataIndex: '品牌', width: 100, render: (v: string) => brandLabelOf(v) },
          { title: '型号', dataIndex: '型号', width: 200, ellipsis: true },
          {
            title: '配置',
            key: 'cfg',
            width: 148,
            ellipsis: true,
            render: (_: unknown, r) => [r['配置1'], r['配置2'], r['配置3']].filter(Boolean).join(' · ') || '—',
          },
          {
            title: '销量',
            dataIndex: '销量',
            width: 100,
            align: 'right',
            render: (v: string) => <span className="tnum" style={numStyle}>{v ? formatInt(Number(v) || 0) : '0'}</span>,
          },
          { title: '来源', dataIndex: '来源', width: 140, ellipsis: true },
        ]}
      />
    </div>
  );
}

export default function MasterTablesPage({ canEdit }: { canEdit: boolean }) {
  const [tab, setTab] = useState<MasterTab>('国家默认平台');

  const switchTab = (next: MasterTab): void => {
    if (next === tab) return;
    if (!confirmLeave()) return;
    setTab(next);
  };

  return (
    <AdminProvider>
      <AdminCard
        title="国家与基础表"
        extra={
          <Segmented
            size="small"
            aria-label="基础表切换"
            value={tab}
            onChange={(v) => switchTab(v as MasterTab)}
            options={MASTER_TABS.map((t) => ({ label: t, value: t }))}
          />
        }
      >
        {tab === '国家默认平台' && <CountryPlatformTab canEdit={canEdit} />}
        {tab === '档位阶梯' && <TierLadderTab canEdit={canEdit} />}
        {tab === '时间匹配' && <TimeMappingTab canEdit={canEdit} />}
        {tab === '链接运营表' && <LinkOpsTab canEdit={canEdit} />}
        {tab === '销量表' && <SalesTab canEdit={canEdit} />}
      </AdminCard>
    </AdminProvider>
  );
}
